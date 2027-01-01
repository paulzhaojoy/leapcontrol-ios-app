// LeapInject.m — 注入官方零跑 App 的增强 dylib（个人自用）
//
// 功能：
//   1. 在官方 App 上覆盖一个可拖动的「零控」悬浮窗，点开是记录/统计入口
//      （直接打开魔搭创空间 Web 工作台，并自动写入管理密码解锁）。
//   2. 在同一进程内通过官方登录管理器读取登录态：
//        - 旧账号凭据：LMLoginToolsManager / LMLoginDataServiceManager（token/refreshtoken/accountID）
//        - 新网关凭据：LMVLocalLoginManager（accessToken/refreshToken/HKDFDeriveKey/signR2/signR3）
//        - 设备标识：LPMDeviceIDManager getDeviceID
//      拼成魔搭 /api/session/import 的 raw_auth（旧凭据 + 内嵌 newAuth），推送给魔搭云端，
//      完全由官方 App 提供零跑登录信息，不再依赖零控 App。
//
// 仅个人设备自用，请勿分发。

#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#import <dispatch/dispatch.h>

#include "home_html.h"

static NSString *const kLPBase = @"lp_inject_base_url";
static NSString *const kLPSecret = @"lp_inject_secret";
static NSString *const kLPPhone = @"lp_inject_phone";
static NSString *const kLPVin = @"lp_inject_vin";
static NSString *const kLPAuto = @"lp_inject_auto_sync";
static NSString *const kLPCheckInEnabled = @"lp_inject_checkin_enabled";
static NSString *const kLPDrawEnabled = @"lp_inject_draw_enabled";
static NSString *const kLPCheckInStatus = @"lp_inject_checkin_status";
static NSString *const kLPCheckInDetail = @"lp_inject_checkin_detail";
static NSString *const kLPCheckInDay = @"lp_inject_checkin_day";
static NSString *const kLPDrawShownDay = @"lp_inject_draw_shown_day";
static void LPCheckInSchedule(BOOL force);

static UIWindow *gLPWindow = nil;
static NSString *gLastResult = @"尚未同步";
static NSString *gLastDetail = @"";
static NSString *gLastWhen = @"";
static NSNumber *gLastOk = nil;  // nil = 尚无结果，@YES/@NO = 上次同步结果
static NSDictionary *gLastSummary = nil;
static BOOL gSyncing = NO;
static NSTimeInterval gLastAutoSync = 0;

#pragma mark - Runtime helpers

static id LPCall(id obj, NSString *name) {
  if (!obj || !name.length) return nil;
  SEL sel = NSSelectorFromString(name);
  if (![obj respondsToSelector:sel]) return nil;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
  @try { return [obj performSelector:sel]; } @catch (NSException *e) { return nil; }
#pragma clang diagnostic pop
}

static id LPKVC(id obj, NSString *key) {
  if (!obj || !key.length) return nil;
  @try { return [obj valueForKey:key]; } @catch (NSException *e) { return nil; }
}

static NSString *LPString(id v) {
  if ([v isKindOfClass:[NSString class]]) return (NSString *)v;
  if ([v isKindOfClass:[NSNumber class]]) return [(NSNumber *)v stringValue];
  return nil;
}

static NSString *LPMask(NSString *s) {
  if (![s isKindOfClass:[NSString class]] || s.length == 0) return @"";
  if (s.length <= 6) return [NSString stringWithFormat:@"***(%lu)", (unsigned long)s.length];
  return [NSString stringWithFormat:@"%@…%@(%lu)", [s substringToIndex:3], [s substringFromIndex:s.length - 2], (unsigned long)s.length];
}

static NSString *LPValidPhone(id raw) {
  NSString *s = LPString(raw);
  if (!s.length) return nil;
  NSMutableString *digits = [NSMutableString string];
  for (NSUInteger i = 0; i < s.length; i++) {
    unichar c = [s characterAtIndex:i];
    if (c >= '0' && c <= '9') [digits appendFormat:@"%C", c];
  }
  if (digits.length == 13 && [digits hasPrefix:@"86"]) digits = [[digits substringFromIndex:2] mutableCopy];
  if (digits.length == 11 && [digits characterAtIndex:0] == '1') return [digits copy];
  return nil;
}

static NSData *LPBase64Decode(NSString *s) {
  if (![s isKindOfClass:[NSString class]] || s.length == 0) return nil;
  NSMutableString *m = [s mutableCopy];
  [m replaceOccurrencesOfString:@"-" withString:@"+" options:0 range:NSMakeRange(0, m.length)];
  [m replaceOccurrencesOfString:@"_" withString:@"/" options:0 range:NSMakeRange(0, m.length)];
  while (m.length % 4 != 0) [m appendString:@"="];
  return [[NSData alloc] initWithBase64EncodedString:m options:NSDataBase64DecodingIgnoreUnknownCharacters];
}

// 与魔搭 leap_client.derive_sign_key 一致：
// signKey = jwt.signature_part XOR signParam.r2 XOR signParam.r3（都按字节异或，取最短长度）
static NSString *LPDeriveSignKey(NSString *accessToken, NSString *r2, NSString *r3) {
  if (![accessToken isKindOfClass:[NSString class]]) return nil;
  NSArray *parts = [accessToken componentsSeparatedByString:@"."];
  if (parts.count != 3) return nil;
  NSData *sig = LPBase64Decode(parts[2]);
  NSData *d2 = LPBase64Decode(r2);
  NSData *d3 = LPBase64Decode(r3);
  if (!sig.length || !d2.length || !d3.length) return nil;
  NSUInteger n = MIN(sig.length, MIN(d2.length, d3.length));
  if (n == 0) return nil;
  NSMutableData *out = [NSMutableData dataWithLength:n];
  const uint8_t *a = sig.bytes, *b = d2.bytes, *c = d3.bytes;
  uint8_t *o = out.mutableBytes;
  for (NSUInteger i = 0; i < n; i++) o[i] = (uint8_t)(a[i] ^ b[i] ^ c[i]);
  return [out base64EncodedStringWithOptions:0];
}

static NSString *LPNormalizeKeyBase64(NSString *raw) {
  if (![raw isKindOfClass:[NSString class]] || raw.length == 0) return nil;
  NSString *s = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (!s.length) return nil;
  BOOL hex = (s.length % 2 == 0 && s.length >= 16);
  if (hex) {
    for (NSUInteger i = 0; i < s.length; i++) {
      unichar c = [s characterAtIndex:i];
      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) { hex = NO; break; }
    }
  }
  if (hex) {
    NSMutableData *data = [NSMutableData dataWithLength:s.length / 2];
    uint8_t *p = data.mutableBytes;
    for (NSUInteger i = 0; i < s.length / 2; i++) {
      unsigned int v = 0;
      (void)[[NSScanner scannerWithString:[s substringWithRange:NSMakeRange(i * 2, 2)]] scanHexInt:&v];
      p[i] = (uint8_t)v;
    }
    return [data base64EncodedStringWithOptions:0];
  }
  NSData *decoded = LPBase64Decode(s);
  if (decoded.length > 0) return s;
  return nil;
}

#pragma mark - Official app credential extraction

static NSDictionary *LPExtractCredentials(void) {
  // ---- 旧账号凭据（账号接口 token/refreshToken，用于换取新网关会话与刷新）----
  NSArray *clsNames = @[
    @"LMLoginToolsManager", @"LMLoginToolsManagerForLoginStateData",
    @"LMLoginToolsManagerForLoginStateManager", @"LMLoginToolsManagerForTokenRefreshAssistant",
    @"LMLoginToolsManagerForLoginTools", @"LMLoginToolsManagerForLoginAndLogout"
  ];
  NSArray *singles = @[@"shareLoginModel", @"shareInstance", @"sharedInstance", @"defaultManager"];
  NSString *oldToken = nil, *oldRefresh = nil, *oldAccount = nil, *oldPhone = nil, *oldSource = @"";
  NSInteger bestScore = -1;
  NSMutableString *diag = [NSMutableString string];
  for (NSString *cn in clsNames) {
    Class cls = NSClassFromString(cn);
    if (!cls) continue;
    id mgr = nil;
    for (NSString *sn in singles) {
      mgr = LPCall((id)cls, sn);
      if (mgr) break;
    }
    if (!mgr) continue;
    NSMutableArray *objs = [NSMutableArray arrayWithObject:mgr];
    id base = LPKVC(mgr, @"currentLoginBaseModel");
    if (base && base != mgr) [objs addObject:base];
    id loginDic = LPCall(mgr, @"loginInfoDic");
    if ([loginDic isKindOfClass:[NSDictionary class]]) [objs addObject:loginDic];
    for (id obj in objs) {
      NSString *t = LPString(LPCall(obj, @"token")) ?: LPString(LPKVC(obj, @"token"));
      NSString *r = LPString(LPCall(obj, @"refreshtoken")) ?: LPString(LPCall(obj, @"refreshToken")) ?: LPString(LPKVC(obj, @"refreshtoken"));
      NSString *a = LPString(LPCall(obj, @"accountID")) ?: LPString(LPCall(obj, @"accountId")) ?: LPString(LPCall(obj, @"userId"));
      if (!t.length && [obj isKindOfClass:[NSDictionary class]]) {
        NSDictionary *d = (NSDictionary *)obj;
        t = LPString(d[@"token"]) ?: LPString(d[@"accessToken"]);
        r = r ?: LPString(d[@"refreshToken"]) ?: LPString(d[@"refreshtoken"]);
        a = a ?: LPString(d[@"accountId"]) ?: LPString(d[@"accountID"]) ?: LPString(d[@"userId"]);
      }
      if (!t.length) continue;
      NSInteger score = 4 + (r.length ? 2 : 0) + (a.length ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        oldToken = t;
        oldRefresh = r ?: @"";
        oldAccount = a ?: @"";
        oldSource = [NSString stringWithFormat:@"%@%@", cn, (obj == mgr ? @"" : @".")];
      }
      NSString *ph = LPValidPhone(LPCall(obj, @"phoneNum")) ?: LPValidPhone(LPCall(obj, @"phoneNumber"));
      if (!oldPhone.length && ph.length) oldPhone = ph;
      id person = LPKVC(obj, @"personInfo");
      if (!oldPhone.length && person) {
        NSString *pp = LPValidPhone(LPCall(person, @"phoneNumber")) ?: LPValidPhone(LPKVC(person, @"phoneNumber"));
        if (pp.length) oldPhone = pp;
      }
      if (!oldPhone.length && [obj isKindOfClass:[NSDictionary class]]) {
        NSString *pp = LPValidPhone(((NSDictionary *)obj)[@"phone"]);
        if (pp.length) oldPhone = pp;
      }
    }
    [diag appendFormat:@"%@=%@;", cn, mgr ? @"Y" : @"N"];
  }

  // ---- 新网关凭据（LMVLocalLoginManager / LMVLocalLoginModel）----
  Class lmCls = NSClassFromString(@"LMVLocalLoginManager");
  id lm = lmCls ? LPCall((id)lmCls, @"shareInstance") : nil;
  id infoMgr = LPKVC(lm, @"infoManager") ?: LPKVC(lm, @"_infoManager");
  id model = LPCall(infoMgr, @"localLocalInfo");
  if (!model) model = LPKVC(infoMgr, @"loginModel");
  if (!model) model = LPKVC(lm, @"loginModel");
  NSString *newToken = LPString(model ? LPKVC(model, @"accessToken") : nil) ?: LPString(LPCall(lm, @"token"));
  NSString *newRefresh = LPString(model ? LPKVC(model, @"refreshToken") : nil);
  NSString *newAccount = LPString(model ? LPKVC(model, @"accountId") : nil)
    ?: LPString(LPCall(lm, @"accountID"))
    ?: LPString(model ? LPKVC(model, @"originalAccountId") : nil);
  NSString *r2 = LPString(model ? LPKVC(model, @"signR2") : nil);
  NSString *r3 = LPString(model ? LPKVC(model, @"signR3") : nil);
  NSString *hkdf = LPString(model ? LPKVC(model, @"HKDFDeriveKey") : nil) ?: LPString(LPCall(lm, @"HKDFDeriveKey"));
  NSString *signKey = LPDeriveSignKey(newToken, r2, r3);
  NSString *signKeySource = @"xor";
  if (!signKey.length) { signKey = LPNormalizeKeyBase64(hkdf); signKeySource = @"hkdf"; }
  if (!newAccount.length) newAccount = oldAccount;

  // ---- 设备标识 / 手机号补充 ----
  Class devCls = NSClassFromString(@"LPMDeviceIDManager");
  NSString *deviceId = LPString(devCls ? LPCall((id)devCls, @"getDeviceID") : nil);
  if (!deviceId.length) deviceId = LPString(devCls ? LPCall((id)devCls, @"getDeviceID_CreateOfNull") : nil);
  if (!oldPhone.length) {
    Class svcCls = NSClassFromString(@"LMVLocalLoginService");
    id svc = svcCls ? LPCall((id)svcCls, @"shareInstance") : nil;
    oldPhone = LPValidPhone(LPCall(svc, @"phoneNumber"));
  }
  NSString *cfgPhone = LPValidPhone([[NSUserDefaults standardUserDefaults] stringForKey:kLPPhone]);
  NSString *phone = cfgPhone ?: oldPhone ?: @"";

  NSMutableDictionary *summary = [NSMutableDictionary dictionary];
  summary[@"oldSource"] = oldSource ?: @"";
  summary[@"oldTokenLen"] = @((NSInteger)(oldToken ? oldToken.length : 0));
  summary[@"oldRefreshLen"] = @((NSInteger)(oldRefresh ? oldRefresh.length : 0));
  summary[@"account"] = LPMask(oldAccount && oldAccount.length ? oldAccount : newAccount);
  summary[@"newTokenLen"] = @((NSInteger)(newToken ? newToken.length : 0));
  summary[@"newRefreshLen"] = @((NSInteger)(newRefresh ? newRefresh.length : 0));
  summary[@"signKeyLen"] = @((NSInteger)(signKey ? signKey.length : 0));
  summary[@"signKeySource"] = signKeySource ?: @"";
  summary[@"device"] = LPMask(deviceId);
  summary[@"phone"] = phone.length ? [NSString stringWithFormat:@"%@****%@", [phone substringToIndex:3], [phone substringFromIndex:7]] : @"未读取";
  summary[@"diag"] = diag;

  NSString *accountFinal = (oldAccount.length ? oldAccount : newAccount);
  NSString *tokenFinal = (oldToken.length ? oldToken : newToken);
  if (!accountFinal.length || !tokenFinal.length) {
    return @{ @"summary": summary, @"error": @"未读取到官方登录信息，请先在官方 App 登录账号", @"phone": phone ?: @"", @"rawAuth": @"" };
  }

  NSMutableDictionary *root = [NSMutableDictionary dictionary];
  root[@"accountId"] = accountFinal;
  root[@"token"] = tokenFinal;
  root[@"refreshToken"] = oldRefresh ?: @"";
  if (deviceId.length) root[@"deviceID"] = deviceId;
  if (phone.length) root[@"phone"] = phone;
  if (newToken.length && signKey.length) {
    NSMutableDictionary *na = [NSMutableDictionary dictionary];
    na[@"accountId"] = newAccount.length ? newAccount : accountFinal;
    na[@"accessToken"] = newToken;
    na[@"refreshToken"] = newRefresh ?: @"";
    na[@"signKeyBase64"] = signKey;
    na[@"accessTokenExpiresAt"] = @(0);
    root[@"newAuth"] = na;
  }
  NSData *data = [NSJSONSerialization dataWithJSONObject:root options:0 error:nil];
  NSString *rawAuth = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"";
  if (!rawAuth.length) {
    return @{ @"summary": summary, @"error": @"凭据序列化失败", @"phone": phone ?: @"", @"rawAuth": @"" };
  }
  return @{ @"summary": summary, @"rawAuth": rawAuth, @"phone": phone ?: @"" };
}

#pragma mark - ModelScope credential push

static NSDictionary *LPSyncNow(void (^completion)(NSDictionary *result)) {
  if (gSyncing) {
    NSDictionary *busy = @{ @"ok": @NO, @"message": @"正在同步中…", @"detail": @"" };
    if (completion) completion(busy);
    return busy;
  }
  NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
  NSString *base = [LPString([ud stringForKey:kLPBase]) stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
  while ([base hasSuffix:@"/"]) base = [base substringToIndex:base.length - 1];
  NSString *secret = LPString([ud stringForKey:kLPSecret]) ?: @"";
  if (base.length < 8 || ![base hasPrefix:@"http"] || secret.length < 8) {
    NSDictionary *cfgErr = @{ @"ok": @NO, @"message": @"请先填写魔搭服务地址和管理密码（至少 8 位）", @"detail": @"" };
    gLastResult = cfgErr[@"message"];
    gLastOk = @NO;
    if (completion) completion(cfgErr);
    return cfgErr;
  }
  gSyncing = YES;
  gLastOk = nil;
  gLastResult = @"正在读取官方登录信息并同步…";
  NSDictionary *cred = LPExtractCredentials();
  if (cred[@"error"]) {
    gSyncing = NO;
    gLastResult = cred[@"error"];
    gLastOk = @NO;
    gLastSummary = cred[@"summary"];
    NSDictionary *errResult = @{ @"ok": @NO, @"message": gLastResult, @"detail": @"", @"summary": gLastSummary ?: @{} };
    if (completion) completion(errResult);
    return errResult;
  }
  gLastSummary = cred[@"summary"];
  NSString *phone = LPString(cred[@"phone"]) ?: @"";
  NSString *vin = LPString([ud stringForKey:kLPVin]) ?: @"";
  NSDictionary *body = @{ @"raw_auth": cred[@"rawAuth"], @"phone": phone, @"vin": vin };
  NSData *bodyData = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
  NSString *urlStr = [base stringByAppendingString:@"/api/session/import"];
  NSURL *url = [NSURL URLWithString:urlStr];
  if (!url || !bodyData) {
    gSyncing = NO;
    gLastResult = @"魔搭服务地址无效";
    gLastOk = @NO;
    NSDictionary *r = @{ @"ok": @NO, @"message": gLastResult, @"detail": @"" };
    if (completion) completion(r);
    return r;
  }
  NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
  req.HTTPMethod = @"POST";
  req.timeoutInterval = 25;
  [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  [req setValue:secret forHTTPHeaderField:@"X-Tracker-Secret"];
  req.HTTPBody = bodyData;

  NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
    NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)response).statusCode : 0;
    NSString *text = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"";
    NSString *msg = @"";
    NSString *detail = text ?: @"";
    BOOL ok = NO;
    if (error) {
      msg = [NSString stringWithFormat:@"无法连接魔搭：%@", error.localizedDescription ?: @"网络错误"];
    } else if (status == 401 || status == 403) {
      msg = @"管理密码不正确";
    } else if (status >= 200 && status < 300) {
      id json = (data.length && text.length) ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
      if ([json isKindOfClass:[NSDictionary class]]) {
        NSDictionary *jd = (NSDictionary *)json;
        id sess = jd[@"session"];
        if (jd[@"ok"] || [sess isKindOfClass:[NSDictionary class]]) {
          ok = YES;
          NSString *vinMasked = [sess isKindOfClass:[NSDictionary class]] ? LPString(((NSDictionary *)sess)[@"vin_masked"]) : nil;
          if (vinMasked.length && ![vinMasked isEqualToString:@"未绑定"]) {
            msg = [NSString stringWithFormat:@"凭据同步成功，已绑定车辆 %@", vinMasked];
          } else {
            msg = @"凭据同步成功，魔搭已开始自动采集";
          }
        } else {
          msg = LPString(jd[@"detail"]) ?: LPString(jd[@"message"]) ?: @"凭据同步失败";
        }
      } else {
        msg = @"凭据同步失败：响应格式异常";
      }
    } else {
      msg = [NSString stringWithFormat:@"魔搭返回 HTTP %ld", (long)status];
    }
    if (detail.length > 600) detail = [detail substringToIndex:600];
    dispatch_async(dispatch_get_main_queue(), ^{
      gSyncing = NO;
      gLastOk = @(ok);
      gLastResult = msg ?: @"";
      gLastDetail = detail ?: @"";
      NSDateFormatter *df = [[NSDateFormatter alloc] init];
      df.dateFormat = @"HH:mm:ss";
      gLastWhen = [df stringFromDate:[NSDate date]];
      NSDictionary *result = @{ @"ok": @(ok), @"message": gLastResult, @"detail": gLastDetail, @"summary": gLastSummary ?: @{}, @"when": gLastWhen };
      if (completion) completion(result);
    });
  }];
  [task resume];
  return @{ @"ok": @YES, @"message": gLastResult, @"detail": @"" };
}

#pragma mark - Overlay UI

// 悬浮窗是一个全屏的 UIWindow（level = Alert + 100）。即使根视图 hitTest 返回 nil，
// UIView.hitTest 在没命中子视图时会回退返回 window 自身，UIKit 就把事件交给这个 window，
// 导致官方 App 页面所有触摸都被挡住、只有悬浮球能点。
// 覆写 UIWindow 的 hitTest：命中自身（空白区域）时返回 nil，让事件穿透到底层窗口。
@interface LPOverlayWindow : UIWindow
@end
@implementation LPOverlayWindow
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event {
  UIView *hit = [super hitTest:point withEvent:event];
  if (hit == self) return nil;
  return hit;
}
@end

@interface LPOverlayRootView : UIView
@property (nonatomic, weak) UIButton *button;
@end
@implementation LPOverlayRootView
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event {
  UIView *hit = [super hitTest:point withEvent:event];
  if (hit == self) return nil;
  return hit;
}
@end

#pragma mark - WebView bridge helpers

// 生成可直接嵌入 evaluateJavaScript 的 JSON 字面量（失败返回 null 字面量）
static NSString *LPJSONLiteral(id obj) {
  if (!obj || obj == [NSNull null]) return @"null";
  if ([obj isKindOfClass:[NSNumber class]]) {
    double d = [obj doubleValue];
    if (d != d || d > 1e308 || d < -1e308) return @"null";  // NaN / Inf 不是合法 JSON
    return [(NSNumber *)obj stringValue];
  }
  NSString *raw = nil;
  if ([obj isKindOfClass:[NSString class]]) {
    NSData *sd = [NSJSONSerialization dataWithJSONObject:@[ obj ] options:0 error:nil];
    NSString *arr = sd ? [[NSString alloc] initWithData:sd encoding:NSUTF8StringEncoding] : nil;
    // arr 形如 ["..."]，取其中 JSON 字面量
    if (arr.length < 2) return @"\"\"";
    raw = [arr substringWithRange:NSMakeRange(1, arr.length - 2)];
  } else {
    if (![NSJSONSerialization isValidJSONObject:obj]) return @"null";
    NSData *d = nil;
    @try { d = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil]; } @catch (NSException *e) { d = nil; }
    if (!d) return @"null";
    raw = [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
  }
  if (!raw) return @"null";
  // U+2028 / U+2029 在旧 JS 引擎里会被当作行终止符，转义后更稳
  NSString *ls = [NSString stringWithUTF8String:"\xE2\x80\xA8"];
  NSString *ps = [NSString stringWithUTF8String:"\xE2\x80\xA9"];
  if (ls.length) raw = [raw stringByReplacingOccurrencesOfString:ls withString:@"\\u2028"];
  if (ps.length) raw = [raw stringByReplacingOccurrencesOfString:ps withString:@"\\u2029"];
  return raw;
}

// 导出文件名只保留最后一段并替换非法字符，避免把文件写到临时目录之外
static NSString *LPSafeFileName(NSString *raw, NSString *fallback) {
  NSString *s = [raw isKindOfClass:[NSString class]] ? [raw lastPathComponent] : @"";
  s = [s stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (!s.length) return fallback;
  NSCharacterSet *bad = [NSCharacterSet characterSetWithCharactersInString:@"/\\:*?\"<>|\r\n\t"];
  NSMutableString *out = [NSMutableString stringWithCapacity:s.length];
  for (NSUInteger i = 0; i < s.length; i++) {
    unichar c = [s characterAtIndex:i];
    if ([bad characterIsMember:c]) [out appendString:@"_"]; else [out appendFormat:@"%C", c];
  }
  if (out.length > 120) return [[out substringToIndex:120] copy];
  return out.length ? [out copy] : fallback;
}

@interface LPOverlayController : UIViewController <WKScriptMessageHandler, WKNavigationDelegate>
@property (nonatomic, strong) UIButton *floatButton;
@property (nonatomic, strong) UIView *panel;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) UILabel *toast;
@property (nonatomic, assign) BOOL moved;
@property (nonatomic, assign) BOOL homeLoaded;
@end

@interface LPOverlayController ()
- (void)openPanel;
- (void)closePanel;
- (void)handlePan:(UIPanGestureRecognizer *)pan;
- (void)buildPanel;
- (void)layoutToast;
- (void)showToast:(NSString *)text;
- (void)hideToast;
- (NSDictionary *)configDict;
- (void)sendStatus;
- (void)sendSyncResult:(NSDictionary *)result;
- (void)prepareScriptsForSecret:(NSString *)secret;
- (void)loadHome;
- (void)loadTracker;
- (void)onSyncButton;
- (void)onBarSyncButton;
- (void)handleApi:(NSDictionary *)body;
- (void)handleSaveFile:(NSDictionary *)body;
- (void)sendApiResult:(id)reqId payload:(NSDictionary *)payload;
- (void)sendSaveResult:(id)reqId payload:(NSDictionary *)payload;
@end

@implementation LPOverlayController

- (void)loadView {
  LPOverlayRootView *v = [[LPOverlayRootView alloc] initWithFrame:UIScreen.mainScreen.bounds];
  v.backgroundColor = [UIColor clearColor];
  v.opaque = NO;
  v.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  self.view = v;
}

- (void)viewDidLoad {
  [super viewDidLoad];
  UIButton *b = [UIButton buttonWithType:UIButtonTypeCustom];
  b.frame = CGRectMake(0, 0, 52, 52);
  [b setTitle:@"零控" forState:UIControlStateNormal];
  [b setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
  b.titleLabel.font = [UIFont boldSystemFontOfSize:13];
  b.backgroundColor = [UIColor colorWithRed:0.0 green:0.58 blue:0.36 alpha:0.96];
  b.layer.cornerRadius = 26;
  b.layer.shadowColor = [UIColor blackColor].CGColor;
  b.layer.shadowOpacity = 0.28;
  b.layer.shadowRadius = 6;
  b.layer.shadowOffset = CGSizeMake(0, 2);
  [b addTarget:self action:@selector(openPanel) forControlEvents:UIControlEventTouchUpInside];
  UIPanGestureRecognizer *pan = [[UIPanGestureRecognizer alloc] initWithTarget:self action:@selector(handlePan:)];
  [b addGestureRecognizer:pan];
  [self.view addSubview:b];
  self.floatButton = b;
  ((LPOverlayRootView *)self.view).button = b;
}

- (void)viewDidLayoutSubviews {
  [super viewDidLayoutSubviews];
  if (self.panel) self.panel.frame = self.view.bounds;
  if (self.toast && self.toast.alpha > 0.01) [self layoutToast];
  UIButton *b = self.floatButton;
  if (!b) return;
  CGRect safe = self.view.bounds;
  if (!self.moved) {
    b.center = CGPointMake(safe.size.width - 40, safe.size.height - 150);
  }
  CGFloat half = 26;
  if (b.center.x < half) b.center = CGPointMake(half, b.center.y);
  if (b.center.x > safe.size.width - half) b.center = CGPointMake(safe.size.width - half, b.center.y);
  if (b.center.y < half) b.center = CGPointMake(b.center.x, half);
  if (b.center.y > safe.size.height - half) b.center = CGPointMake(b.center.x, safe.size.height - half);
}

- (void)handlePan:(UIPanGestureRecognizer *)pan {
  UIView *v = pan.view;
  CGPoint t = [pan translationInView:self.view];
  if (pan.state == UIGestureRecognizerStateBegan || pan.state == UIGestureRecognizerStateChanged) {
    v.center = CGPointMake(v.center.x + t.x, v.center.y + t.y);
    [pan setTranslation:CGPointMake(0, 0) inView:self.view];
    if (fabs(t.x) > 2 || fabs(t.y) > 2) self.moved = YES;
    [self.view setNeedsLayout];
  }
}

- (void)openPanel {
  BOOL first = !self.panel;
  if (first) [self buildPanel];
  self.panel.hidden = NO;
  // 复用已加载的 WebView：不重建 JS 上下文，页面内存缓存与 localStorage 缓存均保留，
  // 仅推送一次原生状态，由页面按 15 分钟 TTL 决定是否静默刷新
  if (first || !self.homeLoaded || !self.webView || self.webView.URL == nil ||
      [self.webView.URL.absoluteString isEqualToString:@"about:blank"]) {
    [self loadHome];
  } else {
    [self sendStatus];
  }
}

- (void)closePanel {
  self.panel.hidden = YES;
  [self.webView endEditing:YES];
}

- (void)buildPanel {
  UIView *panel = [[UIView alloc] initWithFrame:self.view.bounds];
  panel.backgroundColor = [UIColor colorWithRed:0.075 green:0.098 blue:0.122 alpha:1.0];
  panel.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self.view addSubview:panel];
  self.panel = panel;

  UIView *bar = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 0, 0)];
  bar.translatesAutoresizingMaskIntoConstraints = NO;
  bar.backgroundColor = [UIColor colorWithRed:0.075 green:0.098 blue:0.122 alpha:1.0];
  [panel addSubview:bar];

  UIButton *close = [UIButton buttonWithType:UIButtonTypeSystem];
  close.translatesAutoresizingMaskIntoConstraints = NO;
  [close setTitle:@"关闭" forState:UIControlStateNormal];
  [close setTitleColor:[UIColor colorWithRed:0.376 green:0.647 blue:0.98 alpha:1.0] forState:UIControlStateNormal];
  close.titleLabel.font = [UIFont systemFontOfSize:15 weight:UIFontWeightMedium];
  [close addTarget:self action:@selector(closePanel) forControlEvents:UIControlEventTouchUpInside];
  [bar addSubview:close];

  UILabel *title = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 0, 0)];
  title.translatesAutoresizingMaskIntoConstraints = NO;
  title.text = @"零控 · 记录与统计";
  title.font = [UIFont boldSystemFontOfSize:16];
  title.textColor = [UIColor colorWithRed:0.929 green:0.953 blue:0.973 alpha:1.0];
  title.textAlignment = NSTextAlignmentCenter;
  [bar addSubview:title];

  UIButton *sync = [UIButton buttonWithType:UIButtonTypeSystem];
  sync.translatesAutoresizingMaskIntoConstraints = NO;
  [sync setTitle:@"同步凭据" forState:UIControlStateNormal];
  [sync setTitleColor:[UIColor colorWithRed:0.376 green:0.647 blue:0.98 alpha:1.0] forState:UIControlStateNormal];
  sync.titleLabel.font = [UIFont systemFontOfSize:15 weight:UIFontWeightMedium];
  [sync addTarget:self action:@selector(onBarSyncButton) forControlEvents:UIControlEventTouchUpInside];
  [bar addSubview:sync];

  UIView *barLine = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 0, 0)];
  barLine.translatesAutoresizingMaskIntoConstraints = NO;
  barLine.backgroundColor = [UIColor colorWithWhite:1.0 alpha:0.07];
  [bar addSubview:barLine];

  WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
  cfg.userContentController = [[WKUserContentController alloc] init];
  [cfg.userContentController addScriptMessageHandler:self name:@"leapInject"];
  cfg.allowsInlineMediaPlayback = YES;
  WKWebView *web = [[WKWebView alloc] initWithFrame:CGRectMake(0, 0, 0, 0) configuration:cfg];
  web.translatesAutoresizingMaskIntoConstraints = NO;
  web.navigationDelegate = self;
  web.opaque = NO;
  web.backgroundColor = [UIColor colorWithRed:0.075 green:0.098 blue:0.122 alpha:1.0];
  web.scrollView.backgroundColor = [UIColor colorWithRed:0.075 green:0.098 blue:0.122 alpha:1.0];
  web.scrollView.bounces = NO;
  [panel addSubview:web];
  self.webView = web;

  UILabel *toast = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 0, 0)];
  toast.backgroundColor = [UIColor colorWithWhite:0 alpha:0.82];
  toast.textColor = [UIColor whiteColor];
  toast.font = [UIFont systemFontOfSize:13];
  toast.textAlignment = NSTextAlignmentCenter;
  toast.numberOfLines = 0;
  toast.layer.cornerRadius = 8;
  toast.layer.masksToBounds = YES;
  toast.alpha = 0;
  [panel addSubview:toast];
  self.toast = toast;

  UILayoutGuide *safe = panel.safeAreaLayoutGuide;
  [NSLayoutConstraint activateConstraints:@[
    [bar.topAnchor constraintEqualToAnchor:safe.topAnchor],
    [bar.leadingAnchor constraintEqualToAnchor:panel.leadingAnchor],
    [bar.trailingAnchor constraintEqualToAnchor:panel.trailingAnchor],
    [bar.heightAnchor constraintEqualToConstant:48],
    [close.leadingAnchor constraintEqualToAnchor:bar.leadingAnchor constant:12],
    [close.centerYAnchor constraintEqualToAnchor:bar.centerYAnchor],
    [sync.trailingAnchor constraintEqualToAnchor:bar.trailingAnchor constant:-12],
    [sync.centerYAnchor constraintEqualToAnchor:bar.centerYAnchor],
    [title.centerXAnchor constraintEqualToAnchor:bar.centerXAnchor],
    [title.centerYAnchor constraintEqualToAnchor:bar.centerYAnchor],
    [barLine.leadingAnchor constraintEqualToAnchor:bar.leadingAnchor],
    [barLine.trailingAnchor constraintEqualToAnchor:bar.trailingAnchor],
    [barLine.bottomAnchor constraintEqualToAnchor:bar.bottomAnchor],
    [barLine.heightAnchor constraintEqualToConstant:0.5],
    [web.topAnchor constraintEqualToAnchor:bar.bottomAnchor],
    [web.leadingAnchor constraintEqualToAnchor:panel.leadingAnchor],
    [web.trailingAnchor constraintEqualToAnchor:panel.trailingAnchor],
    [web.bottomAnchor constraintEqualToAnchor:panel.bottomAnchor]
  ]];
}

// toast 不参与 Auto Layout：按文本测量宽高后手动居中于面板底部（数值与 9 以下安全区兼容）
- (void)layoutToast {
  if (!self.toast || !self.panel) return;
  CGFloat panelW = self.panel.bounds.size.width;
  CGFloat panelH = self.panel.bounds.size.height;
  if (panelW <= 0) panelW = UIScreen.mainScreen.bounds.size.width;
  if (panelH <= 0) panelH = UIScreen.mainScreen.bounds.size.height;
  NSString *text = self.toast.text ?: @"";
  UIFont *font = self.toast.font ?: [UIFont systemFontOfSize:13];
  CGSize maxSize = CGSizeMake(MAX(160, panelW - 56), 220);
  NSDictionary *attrs = @{ NSFontAttributeName: font };
  CGRect r = [text boundingRectWithSize:maxSize
                                options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                             attributes:attrs
                                context:nil];
  CGFloat w = MIN(panelW - 32, MAX(80, ceil(r.size.width) + 28));
  CGFloat h = ceil(r.size.height) + 18;
  if (h < 30) h = 30;
  CGFloat bottomInset = 24;
  if (@available(iOS 11.0, *)) bottomInset += self.panel.safeAreaInsets.bottom;
  self.toast.bounds = CGRectMake(0, 0, w, h);
  self.toast.center = CGPointMake(panelW / 2.0, panelH - bottomInset - h / 2.0);
}

- (void)showToast:(NSString *)text {
  if (!text.length) return;
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self.toast) return;
    self.toast.text = text;
    [self.panel layoutIfNeeded];
    [self layoutToast];
    self.toast.alpha = 1;
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(hideToast) object:nil];
    [self performSelector:@selector(hideToast) withObject:nil afterDelay:3.0];
  });
}

- (void)hideToast {
  [UIView animateWithDuration:0.25 animations:^{ self.toast.alpha = 0; }];
}

- (NSDictionary *)configDict {
  NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
  return @{
    @"baseUrl": LPString([ud stringForKey:kLPBase]) ?: @"",
    @"secret": LPString([ud stringForKey:kLPSecret]) ?: @"",
    @"phone": LPString([ud stringForKey:kLPPhone]) ?: @"",
    @"vin": LPString([ud stringForKey:kLPVin]) ?: @"",
    @"autoSync": @([ud objectForKey:kLPAuto] ? [ud boolForKey:kLPAuto] : YES)
  };
}

- (void)sendStatus {
  if (!self.webView) return;
  id okValue = gLastOk ? (id)gLastOk : (id)[NSNull null];
  NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
  NSDictionary *payload = @{
    @"config": [self configDict],
    @"sync": @{
      @"message": gLastResult ?: @"",
      @"detail": gLastDetail ?: @"",
      @"when": gLastWhen ?: @"",
      @"busy": @(gSyncing),
      @"ok": okValue
    },
    @"checkIn": @{
      @"enabled": @([ud objectForKey:kLPCheckInEnabled] ? [ud boolForKey:kLPCheckInEnabled] : YES),
      @"drawEnabled": @([ud objectForKey:kLPDrawEnabled] ? [ud boolForKey:kLPDrawEnabled] : YES),
      @"status": LPString([ud stringForKey:kLPCheckInStatus]) ?: @"",
      @"detail": LPString([ud stringForKey:kLPCheckInDetail]) ?: @"",
      @"day": LPString([ud stringForKey:kLPCheckInDay]) ?: @"",
      @"drawDay": LPString([ud stringForKey:kLPDrawShownDay]) ?: @""
    },
    @"summary": gLastSummary ?: @{}
  };
  NSData *d = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  if (!d) return;
  NSString *json = [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
  NSString *js = [NSString stringWithFormat:@"window.__lpInjectStatus && window.__lpInjectStatus(%@);", json];
  [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)sendSyncResult:(NSDictionary *)result {
  if (!self.webView) return;
  NSData *d = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  if (!d) return;
  NSString *json = [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
  NSString *js = [NSString stringWithFormat:@"window.__lpInjectOnSync && window.__lpInjectOnSync(%@);", json];
  [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)prepareScriptsForSecret:(NSString *)secret {
  WKUserContentController *ucc = self.webView.configuration.userContentController;
  [ucc removeAllUserScripts];
  if (secret.length) {
    NSData *sd = [NSJSONSerialization dataWithJSONObject:@[secret] options:0 error:nil];
    NSString *arr = sd ? [[NSString alloc] initWithData:sd encoding:NSUTF8StringEncoding] : @"[\"\"]";
    // arr 形如 ["secret"]，取其中 JSON 字面量
    NSString *lit = [arr substringWithRange:NSMakeRange(1, arr.length - 2)];
    NSString *script = [NSString stringWithFormat:
      @"(function(){try{var s=%@;if(s){localStorage.setItem('leapauto_tracker_secret_v1',s);sessionStorage.setItem('leapauto_tracker_secret_v1',s);}}catch(e){}})();",
      lit];
    [ucc addUserScript:[[WKUserScript alloc] initWithSource:script injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:false]];
  }
}

- (void)loadHome {
  [self prepareScriptsForSecret:nil];
  NSString *html = [NSString stringWithUTF8String:(const char *)kHomeHTML];
  // 固定同源 baseURL：WKWebView 下 about:blank 属不透明源，localStorage 无法持久化；
  // 页面所有资源内联、API 经原生桥接代理，因此不会向该域名发起任何请求。
  NSURL *base = [NSURL URLWithString:@"https://leapmore.local/"];
  self.homeLoaded = YES;
  [self.webView loadHTMLString:html ?: @"<html><body></body></html>" baseURL:base];
}

- (void)loadTracker {
  NSDictionary *cfg = [self configDict];
  NSString *base = cfg[@"baseUrl"];
  while ([base hasSuffix:@"/"]) base = [base substringToIndex:base.length - 1];
  if (base.length < 8 || ![base hasPrefix:@"http"]) {
    [self showToast:@"请先在下方填写并保存魔搭服务地址"];
    return;
  }
  [self prepareScriptsForSecret:cfg[@"secret"]];
  self.homeLoaded = NO;
  NSURL *url = [NSURL URLWithString:[base stringByAppendingString:@"/"]];
  if (!url) { [self showToast:@"魔搭地址无效"]; return; }
  [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
}

- (void)onSyncButton {
  [self showToast:@"正在同步官方登录信息…"];
  __weak typeof(self) weakSelf = self;
  LPSyncNow(^(NSDictionary *result) {
    __strong typeof(weakSelf) strongSelf = weakSelf;
    if (!strongSelf) return;
    [strongSelf showToast:result[@"message"] ?: @"同步完成"];
    [strongSelf sendSyncResult:result];
    [strongSelf sendStatus];
  });
}

- (void)onBarSyncButton {
  // 顶栏「同步凭据」：优先打开页面内的同步凭据面板（含状态/配置/诊断），页面不可用再直接触发同步
  if (!self.webView) return;
  __weak typeof(self) weakSelf = self;
  [self.webView evaluateJavaScript:@"(function(){ if (window.__lpOpenSync) { window.__lpOpenSync(); return 1; } return 0; })()"
                 completionHandler:^(id result, NSError *error) {
    BOOL opened = !error && [result respondsToSelector:@selector(intValue)] && [result intValue] == 1;
    if (!opened) {
      dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf onSyncButton]; });
    }
  }];
}

#pragma mark - WebView bridge: 魔搭 API 代理（WKWebView 直连会被 CORS 拦截，统一由原生 NSURLSession 转发）

- (void)sendApiResult:(id)reqId payload:(NSDictionary *)payload {
  NSString *lit = LPJSONLiteral(payload);
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self.webView) return;
    NSString *js = [NSString stringWithFormat:@"window.__lpApiResult && window.__lpApiResult(%@,%@);",
                    LPJSONLiteral(reqId ?: @0), lit];
    [self.webView evaluateJavaScript:js completionHandler:nil];
  });
}

- (void)handleApi:(NSDictionary *)body {
  id reqId = body[@"id"] ?: @0;
  NSString *method = [LPString(body[@"method"]) uppercaseString] ?: @"GET";
  NSString *path = LPString(body[@"path"]) ?: @"";
  NSString *rawBody = LPString(body[@"body"]) ?: @"";
  NSDictionary *cfg = [self configDict];
  NSString *base = LPString(cfg[@"baseUrl"]) ?: @"";
  NSString *secret = LPString(cfg[@"secret"]) ?: @"";
  while ([base hasSuffix:@"/"]) base = [base substringToIndex:base.length - 1];
  if (base.length < 8 || ![base hasPrefix:@"http"] || secret.length < 8) {
    [self sendApiResult:reqId payload:@{ @"ok": @NO, @"status": @0, @"error": @"尚未配置魔搭服务地址或管理密码" }];
    return;
  }
  if (![path hasPrefix:@"/api/"]) {
    [self sendApiResult:reqId payload:@{ @"ok": @NO, @"status": @0, @"error": @"非法接口路径" }];
    return;
  }
  NSURL *url = [NSURL URLWithString:[base stringByAppendingString:path]];
  if (!url) {
    [self sendApiResult:reqId payload:@{ @"ok": @NO, @"status": @0, @"error": @"魔搭服务地址无效" }];
    return;
  }
  if (method.length == 0) method = @"GET";
  NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
  req.HTTPMethod = method;
  req.timeoutInterval = 20;   // 页面侧 25 秒看门狗，留出余量
  [req setValue:secret forHTTPHeaderField:@"X-Tracker-Secret"];
  [req setValue:@"application/json" forHTTPHeaderField:@"Accept"];
  if (rawBody.length && !([method isEqualToString:@"GET"] || [method isEqualToString:@"HEAD"])) {
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    req.HTTPBody = [rawBody dataUsingEncoding:NSUTF8StringEncoding];
  }
  __weak typeof(self) weakSelf = self;
  NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req
    completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
      NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)response).statusCode : 0;
      if (error) {
        NSString *msg = nil;
        if (error.code == NSURLErrorTimedOut) {
          msg = @"请求超时，请稍后重试";
        } else if (error.code == NSURLErrorNotConnectedToInternet || error.code == NSURLErrorNetworkConnectionLost || error.code == NSURLErrorDataNotAllowed) {
          msg = @"网络不可用，请检查手机网络连接";
        } else {
          msg = [NSString stringWithFormat:@"无法连接魔搭：%@", error.localizedDescription ?: @"网络错误"];
        }
        [weakSelf sendApiResult:reqId payload:@{ @"ok": @NO, @"status": @0, @"error": msg }];
        return;
      }
      id json = nil;
      if (data.length) {
        @try { json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil]; } @catch (NSException *e) { json = nil; }
      }
      BOOL ok = (status >= 200 && status < 300);
      NSMutableDictionary *res = [NSMutableDictionary dictionary];
      res[@"ok"] = @(ok);
      res[@"status"] = @(status);
      if (json) {
        res[@"data"] = json;
      } else if (ok) {
        // 2xx 但响应体为空/非 JSON：给一个空对象，页面侧按成功处理
        res[@"data"] = @{};
      }
      if (!ok) {
        BOOL hasDetail = [json isKindOfClass:[NSDictionary class]] && ((NSDictionary *)json)[@"detail"] != nil;
        if (!hasDetail) res[@"error"] = [NSString stringWithFormat:@"HTTP %ld", (long)status];
        NSString *text = data.length ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"";
        if (text.length) res[@"text"] = text.length > 1200 ? [text substringToIndex:1200] : text;
      }
      [weakSelf sendApiResult:reqId payload:res];
    }];
  [task resume];
}

#pragma mark - WebView bridge: 导出文件保存（系统分享面板 / 存到「文件」）

- (void)sendSaveResult:(id)reqId payload:(NSDictionary *)payload {
  NSString *lit = LPJSONLiteral(payload);
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self.webView) return;
    NSString *js = [NSString stringWithFormat:@"window.__lpSaveResult && window.__lpSaveResult(%@,%@);",
                    LPJSONLiteral(reqId ?: @0), lit];
    [self.webView evaluateJavaScript:js completionHandler:nil];
  });
}

- (void)handleSaveFile:(NSDictionary *)body {
  id reqId = body[@"id"] ?: @0;
  NSString *kind = LPString(body[@"kind"]) ?: @"";
  NSString *rawName = LPString(body[@"name"]) ?: @"";
  NSString *b64 = LPString(body[@"base64"]) ?: @"";
  BOOL isPng = [kind isEqualToString:@"png"];
  NSString *fallback = [NSString stringWithFormat:@"leapmore-export.%@", isPng ? @"png" : @"csv"];
  NSString *name = LPSafeFileName(rawName, fallback);
  NSData *fileData = b64.length ? [[NSData alloc] initWithBase64EncodedString:b64 options:NSDataBase64DecodingIgnoreUnknownCharacters] : nil;
  if (!fileData.length) {
    [self sendSaveResult:reqId payload:@{ @"error": @"导出内容为空" }];
    return;
  }
  NSString *dir = [NSTemporaryDirectory() stringByAppendingPathComponent:@"leapmore-export"];
  NSFileManager *fm = [NSFileManager defaultManager];
  NSError *dirErr = nil;
  if (![fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:&dirErr]) {
    [self sendSaveResult:reqId payload:@{ @"error": dirErr.localizedDescription ?: @"无法创建导出目录" }];
    return;
  }
  NSString *filePath = [dir stringByAppendingPathComponent:name];
  NSError *wrErr = nil;
  if (![fileData writeToFile:filePath options:NSDataWritingAtomic error:&wrErr]) {
    [self sendSaveResult:reqId payload:@{ @"error": wrErr.localizedDescription ?: @"写入文件失败" }];
    return;
  }
  NSURL *fileURL = [NSURL fileURLWithPath:filePath];
  __weak typeof(self) weakSelf = self;
  dispatch_async(dispatch_get_main_queue(), ^{
    __strong typeof(weakSelf) strongSelf = weakSelf;
    if (!strongSelf) return;
    [strongSelf.view endEditing:YES];
    UIActivityViewController *avc = [[UIActivityViewController alloc] initWithActivityItems:@[ fileURL ] applicationActivities:nil];
    if (UI_USER_INTERFACE_IDIOM() == UIUserInterfaceIdiomPad && avc.popoverPresentationController) {
      UIView *src = strongSelf.view;
      avc.popoverPresentationController.sourceView = src;
      avc.popoverPresentationController.sourceRect = CGRectMake(CGRectGetMidX(src.bounds), CGRectGetMidY(src.bounds), 0, 0);
      avc.popoverPresentationController.permittedArrowDirections = 0;
    }
    avc.completionWithItemsHandler = ^(UIActivityType activityType, BOOL completed, NSArray *returnedItems, NSError *activityError) {
      if (activityError) {
        [weakSelf sendSaveResult:reqId payload:@{ @"error": activityError.localizedDescription ?: @"保存失败" }];
      } else if (completed) {
        [weakSelf sendSaveResult:reqId payload:@{ @"ok": @YES }];
      } else {
        [weakSelf sendSaveResult:reqId payload:@{ @"cancelled": @YES }];
      }
      // 分享面板关闭后延迟清理临时文件，给「存储到文件」等异步拷贝留时间
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(60 * NSEC_PER_SEC)), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        [[NSFileManager defaultManager] removeItemAtPath:filePath error:nil];
      });
    };
    UIViewController *host = strongSelf;
    while (host.presentedViewController) host = host.presentedViewController;
    [host presentViewController:avc animated:YES completion:nil];
  });
}

- (void)userContentController:(WKUserContentController *)ucc didReceiveScriptMessage:(WKScriptMessage *)message {
  if (![message.name isEqualToString:@"leapInject"]) return;
  NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? (NSDictionary *)message.body : @{};
  NSString *action = LPString(body[@"action"]) ?: @"";
  if ([action isEqualToString:@"ready"]) {
    [self sendStatus];
  } else if ([action isEqualToString:@"saveConfig"]) {
    NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
    NSString *base = LPString(body[@"baseUrl"]) ?: @"";
    base = [base stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    while ([base hasSuffix:@"/"]) base = [base substringToIndex:base.length - 1];
    [ud setObject:base forKey:kLPBase];
    [ud setObject:(LPString(body[@"secret"]) ?: @"") forKey:kLPSecret];
    [ud setObject:(LPString(body[@"phone"]) ?: @"") forKey:kLPPhone];
    [ud setObject:(LPString(body[@"vin"]) ?: @"") forKey:kLPVin];
    [ud setBool:[body[@"autoSync"] boolValue] forKey:kLPAuto];
    [ud synchronize];
    [self sendStatus];
    [self showToast:@"配置已保存"];
  } else if ([action isEqualToString:@"sync"]) {
    [self onSyncButton];
  } else if ([action isEqualToString:@"api"]) {
    [self handleApi:body];
  } else if ([action isEqualToString:@"saveFile"]) {
    [self handleSaveFile:body];
  } else if ([action isEqualToString:@"openTracker"]) {
    [self loadTracker];
  } else if ([action isEqualToString:@"checkInConfig"]) {
    NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
    BOOL enabled = [body[@"enabled"] boolValue];
    BOOL drawEnabled = [body[@"drawEnabled"] boolValue];
    [ud setBool:enabled forKey:kLPCheckInEnabled];
    [ud setBool:drawEnabled forKey:kLPDrawEnabled];
    [ud synchronize];
    [self sendStatus];
    [self showToast:@"签到设置已保存"];
    if (enabled) LPCheckInSchedule(YES);
  } else if ([action isEqualToString:@"checkInNow"]) {
    LPCheckInSchedule(YES);
    [self showToast:@"已开始检查签到与抽奖资格"];
  } else if ([action isEqualToString:@"close"]) {
    [self closePanel];
  }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  if (self.homeLoaded) [self sendStatus];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  NSString *msg = [NSString stringWithFormat:@"页面加载失败：%@", error.localizedDescription ?: @"未知错误"];
  [self showToast:msg];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  NSString *msg = [NSString stringWithFormat:@"页面加载失败：%@", error.localizedDescription ?: @"未知错误"];
  [self showToast:msg];
}
@end

#pragma mark - Daily check-in & lucky draw (source: ZeroControl App)

#define LPCheckInLog(fmt, ...) NSLog(@"[LeapInject][checkin] " fmt, ##__VA_ARGS__)
static void LPCheckInRun(void);
static void LPCheckInFlushStatus(void);
static void LPCheckInSetStatus(NSString *status, NSString *detail);
static void LPCheckInFinish(BOOL forceAgain);

static NSString *const LPCheckInGateway = @"https://app-front-gateway.leapmotor.cn/app-usergrow/";
static NSString *const LPCheckInH5InfoURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-growth/h5-info";
static NSString *const LPCheckInSignHomepageURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/sign-homepage-info";
static NSString *const LPCheckInCheckLotteryURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/check-lottery";
static NSString *const LPCheckInUserTagsURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/yz-user-tags";
static NSString *const LPCheckInPageURL = @"https://apptec.leapmotor.com/lpv/user-level/my-level.html?APPFullScreen=true";
static NSString *const LPCheckInFallbackDrawURL = @"https://user-growth.leapmotor.com/sign-in?APPFullScreen=true";
static BOOL LPCheckInIsTrue(id v) {
  if ([v isKindOfClass:[NSNumber class]]) return [v boolValue];
  if ([v isKindOfClass:[NSString class]]) {
    NSString *s = [(NSString *)v lowercaseString];
    return [s isEqualToString:@"true"] || [s isEqualToString:@"1"];
  }
  return NO;
}

static BOOL LPCheckInCode200(id resp) {
  if (![resp isKindOfClass:[NSDictionary class]]) return NO;
  id code = ((NSDictionary *)resp)[@"code"];
  if ([code isKindOfClass:[NSNumber class]]) return [code integerValue] == 200;
  if ([code isKindOfClass:[NSString class]]) return [code integerValue] == 200;
  return NO;
}

static NSDictionary *LPCheckInFlat(id value) {
  if (![value isKindOfClass:[NSDictionary class]]) return @{};
  NSMutableDictionary *d = [(NSDictionary *)value mutableCopy];
  NSDictionary *inner = d[@"data"];
  if ([inner isKindOfClass:[NSDictionary class]]) [d addEntriesFromDictionary:inner];
  return d;
}

static NSString *LPCheckInTodayBeijing(void) {
  NSDateFormatter *f = [[NSDateFormatter alloc] init];
  f.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:8 * 3600];
  f.dateFormat = @"yyyy-MM-dd";
  return [f stringFromDate:[NSDate date]];
}
// LPExtractCredentials 返回 {summary, rawAuth, phone}；token/accountId 在 rawAuth JSON 内
static NSDictionary *LPCheckInCredAuth(void) {
  NSDictionary *cred = LPExtractCredentials();
  NSString *raw = LPString(cred[@"rawAuth"]);
  NSData *data = [raw dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *auth = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
  return [auth isKindOfClass:[NSDictionary class]] ? auth : @{};
}

// 与零控 LeapCheckInPlugin.swift 身份桥一致：LMAccID = userId, APPToken = token
static NSDictionary *LPCheckInIdentity(NSDictionary *auth) {
  NSMutableDictionary *identity = [NSMutableDictionary dictionary];
  identity[@"LMAccID"] = auth[@"accountId"] ?: @"";
  identity[@"APPToken"] = auth[@"token"] ?: @"";
  identity[@"APPPlatform"] = @"ios";
  return identity;
}

static NSString *LPCheckInJSON(id obj) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
  return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{}";
}
#pragma mark - Network

static NSDictionary *LPCheckInRequest(NSString *method, NSString *urlString, NSDictionary *headers,
                               NSString *body, NSInteger *statusOut) {
  if (statusOut) *statusOut = 0;
  NSURL *url = [NSURL URLWithString:urlString];
  if (!url) return nil;
  NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url
                                                     cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                                                 timeoutInterval:12.0];
  req.HTTPMethod = method;
  for (NSString *k in headers) [req setValue:headers[k] forHTTPHeaderField:k];
  if (body) req.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];

  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSData *respData = nil;
  __block NSInteger status = 0;
  NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req
    completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
      if ([response isKindOfClass:[NSHTTPURLResponse class]]) status = ((NSHTTPURLResponse *)response).statusCode;
      respData = error ? nil : data;
      dispatch_semaphore_signal(sem);
    }];
  [task resume];
  dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(14.0 * NSEC_PER_SEC)));
  if (statusOut) *statusOut = status;
  if (!respData.length) return nil;
  id json = [NSJSONSerialization JSONObjectWithData:respData options:0 error:nil];
  return [json isKindOfClass:[NSDictionary class]] ? json : nil;
}

static NSDictionary *LPCheckInAuthHeaders(NSString *token, NSString *method) {
  NSMutableDictionary *h = [NSMutableDictionary dictionary];
  h[@"XFX-CDN-CROSS-NODE"] = token ?: @"";
  h[@"C-VERSIONS"] = @"H5";
  if (![method isEqualToString:@"GET"]) {
    h[@"Content-Type"] = @"application/x-www-form-urlencoded; charset=UTF-8";
  }
  return h;
}

static BOOL LPCheckInSigned(NSString *token, BOOL *expired, NSString **detailOut) {
  if (expired) *expired = NO;
  if (detailOut) *detailOut = @"";
  NSInteger status = 0;
  NSDictionary *r = LPCheckInRequest(@"GET", LPCheckInH5InfoURL, LPCheckInAuthHeaders(token, @"GET"), nil, &status);
  NSDictionary *d = LPCheckInFlat(r);
  if (status == 401 || ([d[@"code"] respondsToSelector:@selector(integerValue)] && [d[@"code"] integerValue] == 401)) {
    if (expired) *expired = YES;
    if (detailOut) *detailOut = [NSString stringWithFormat:@"h5-info HTTP %ld code=%@", (long)status, LPString(d[@"code"]) ?: @"401"];
    return NO;
  }
  if (!r) {
    if (detailOut) *detailOut = [NSString stringWithFormat:@"h5-info 无响应 HTTP %ld", (long)status];
    return NO;
  }
  id state = d[@"signInState"];
  NSString *s = LPString(state);
  if (detailOut) *detailOut = [NSString stringWithFormat:@"h5-info HTTP %ld code=%@ signInState=%@",
                               (long)status, LPString(d[@"code"]) ?: @"?", s ?: @"?"];
  LPCheckInLog(@"h5-info HTTP %ld code=%@ signInState=%@", (long)status, LPString(d[@"code"]) ?: @"?", s ?: @"?");
  if ([s isEqualToString:@"1"]) return YES;
  if ([state respondsToSelector:@selector(boolValue)] && [state boolValue]) return YES;
  return NO;
}

#pragma mark - WebView helpers

static UIViewController *LPCheckInTopViewController(void) {
  UIApplication *app = [UIApplication sharedApplication];
  UIWindow *key = nil;
  for (UIWindow *w in app.windows) {
    if (w != gLPWindow && w.isKeyWindow) { key = w; break; }
  }
  if (!key) {
    for (UIWindow *w in app.windows) {
      if (w != gLPWindow && w.rootViewController) { key = w; break; }
    }
  }
  if (!key) return nil;
  UIViewController *vc = key.rootViewController;
  while (vc.presentedViewController) vc = vc.presentedViewController;
  if ([vc isKindOfClass:[UINavigationController class]]) {
    UINavigationController *nav = (UINavigationController *)vc;
    if (nav.topViewController) return nav.topViewController;
  }
  return vc;
}

static NSString *LPCheckInIdentityScript(NSDictionary *identity) {
  NSString *json = LPCheckInJSON(identity);
  return [NSString stringWithFormat:
    @"(function(){var current=%@;function result(){var snapshot={};for(var k in current){if(Object.prototype.hasOwnProperty.call(current,k))snapshot[k]=current[k];}"
    "var resolved=Promise.resolve(snapshot);"
    "Object.defineProperty(snapshot,'then',{value:function(a,b){return resolved.then(a,b);},enumerable:false});"
    "Object.defineProperty(snapshot,'catch',{value:function(a){return resolved.catch(a);},enumerable:false});"
    "Object.defineProperty(snapshot,'finally',{value:function(a){return resolved.finally(a);},enumerable:false});"
    "Object.defineProperty(snapshot,'toString',{value:function(){return JSON.stringify(current);},enumerable:false});"
    "return snapshot;}"
    "window._userInfo=current;window.LMGetID1=function(){return result();};"
    "window.LMSyncGetID1=function(){return current;};"
    "window.LMGetStatusBarHeight=function(){return 44;};})();", json];
}

static NSString *const LPCheckInJS =
  @"(function(identity,submit){"
  "if(window!==window.top||location.origin!=='https://apptec.leapmotor.com'||location.pathname!=='/lpv/user-level/my-level.html')return 'waiting';"
  "if(!window.LMGetID1)window.LMGetID1=function(){return identity;};"
  "if(document.querySelector('.sign .sign-btn'))return 'signed';"
  "var cap=document.querySelector('.geetest_box, .geetest_panel, iframe[src*=\"geetest\"], .captcha, .verify-box');"
  "if(cap&&cap.getBoundingClientRect().height>0)return 'manual';"
  "var button=document.querySelector('.sign .task-btn-sign');"
  "if(!button||!button.getBoundingClientRect().height||button.textContent.trim()!=='签到'||!(window.SMSdk&&typeof window.SMSdk.getDeviceId==='function'))return 'waiting';"
  "if(!submit)return 'ready';"
  "button.click();return 'submitted';})";

static NSString *const LPCheckInDrawJS =
  @"(function(){function notify(s){try{window.webkit.messageHandlers.LMDrawStatus.postMessage(s);}catch(e){}}"
  "function blocked(){var c=document.querySelector('.geetest_box, .geetest_panel, iframe[src*=\"geetest\"], .captcha, .verify-box');return !!(c&&c.getBoundingClientRect().height>0);}"
  "function findButton(){var nodes=document.querySelectorAll('button,a,div,span,.sign-pop-btn,.task-btn-sign');"
  "for(var i=0;i<nodes.length;i++){var el=nodes[i],r=el.getBoundingClientRect();if(r.width<40||r.height<24)continue;"
  "var t=(el.textContent||'').trim();if(!t||t.length>24)continue;"
  "if(/^(立即抽奖|去抽奖|开始抽奖|抽一次|抽签|免费抽奖|抽奖)$/.test(t))return el;}return null;}"
  "var n=0,timer=setInterval(function(){n++;if(n>60){clearInterval(timer);notify('waiting');return;}"
  "if(blocked())return;var b=findButton();if(!b)return;clearInterval(timer);notify('clicked');"
  "try{b.click();}catch(e){notify('waiting');}},500);})();";

static NSString *LPCheckInWithSRApp(NSString *urlString) {
  NSURLComponents *c = [NSURLComponents componentsWithString:urlString];
  if (!c) return urlString;
  NSMutableArray *items = [NSMutableArray arrayWithArray:c.queryItems ?: @[]];
  NSMutableArray *filtered = [NSMutableArray array];
  for (NSURLQueryItem *it in items) {
    if (![it.name.lowercaseString isEqualToString:@"sr"]) [filtered addObject:it];
  }
  [filtered addObject:[NSURLQueryItem queryItemWithName:@"sr" value:@"app"]];
  c.queryItems = filtered;
  return c.URL.absoluteString ?: urlString;
}

#pragma mark - Hidden check-in runner

@interface LPCheckInRunner : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) WKWebView *web;
@property (nonatomic, strong) NSTimer *timer;
@property (nonatomic, copy) NSString *identityJSON;
@property (nonatomic, copy) void (^completion)(NSString *state);
@property (nonatomic, assign) NSInteger ticks;
@property (nonatomic, assign) BOOL submitted;
@property (nonatomic, assign) BOOL done;
- (void)finish:(NSString *)state;
@end

static LPCheckInRunner *LPCheckInActiveRunner = nil;

@implementation LPCheckInRunner

- (instancetype)initWithIdentity:(NSDictionary *)identity completion:(void (^)(NSString *))completion {
  self = [super init];
  if (self) {
    _identityJSON = LPCheckInJSON(identity);
    _completion = [completion copy];
  }
  return self;
}

- (void)start {
  if (self.done) return;
  WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
  WKUserContentController *cc = [[WKUserContentController alloc] init];
  NSString *identityScript = [NSString stringWithFormat:
    @"(function(){var identity=%@;if(!window.LMGetID1)window.LMGetID1=function(){return identity;};"
    "if(!window.LMSyncGetID1)window.LMSyncGetID1=function(){return identity;};})();", self.identityJSON];
  [cc addUserScript:[[WKUserScript alloc] initWithSource:identityScript
                                           injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                        forMainFrameOnly:NO]];
  cfg.userContentController = cc;

  WKWebView *web = [[WKWebView alloc] initWithFrame:CGRectMake(0, 0, 1, 1) configuration:cfg];
  web.hidden = YES;
  web.userInteractionEnabled = NO;
  web.accessibilityElementsHidden = YES;
  web.navigationDelegate = self;
  self.web = web;
  UIViewController *top = LPCheckInTopViewController();
  if (!top) { [self finish:@"manual"]; return; }
  [top.view insertSubview:web atIndex:0];
  [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:LPCheckInPageURL]]];
  __weak typeof(self) weak = self;
  self.timer = [NSTimer scheduledTimerWithTimeInterval:0.65 repeats:YES block:^(NSTimer *t) {
    [weak step];
  }];
}

- (void)step {
  if (self.done) return;
  self.ticks++;
  if (self.ticks > 36) { [self finish:@"manual"]; return; }
  NSString *submit = self.submitted ? @"true" : @"false";
  NSString *js = [NSString stringWithFormat:@"%@(%@,%@)", LPCheckInJS, self.identityJSON, submit];
  __weak typeof(self) weak = self;
  [self.web evaluateJavaScript:js completionHandler:^(id result, NSError *error) {
    if (weak.done) return;
    NSString *state = [result isKindOfClass:[NSString class]] ? result : @"waiting";
    if ([state isEqualToString:@"signed"] || [state isEqualToString:@"manual"]) {
      [weak finish:state];
    } else if ([state isEqualToString:@"ready"] && !weak.submitted) {
      weak.submitted = YES;
      NSString *clickJS = [NSString stringWithFormat:@"%@(%@,true)", LPCheckInJS, weak.identityJSON];
      [weak.web evaluateJavaScript:clickJS completionHandler:^(id ignored, NSError *err) {}];
    }
  }];
}

- (void)finish:(NSString *)state {
  if (self.done) return;
  self.done = YES;
  [self.timer invalidate];
  self.timer = nil;
  [self.web stopLoading];
  self.web.navigationDelegate = nil;
  [self.web removeFromSuperview];
  self.web = nil;
  if (self.completion) self.completion(state);
  self.completion = nil;
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self finish:@"manual"];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self finish:@"manual"];
}

@end

#pragma mark - Lucky draw qualification

static NSString *LPCheckInOfficialURL(id value) {
  NSString *s = LPString(value);
  if (!s || ![s hasPrefix:@"https://"]) return nil;
  NSURL *u = [NSURL URLWithString:s];
  NSString *h = u.host.lowercaseString;
  if (!h) return nil;
  BOOL ok = [h isEqualToString:@"apptec.leapmotor.cn"] || [h isEqualToString:@"apptec.leapmotor.com"]
         || [h isEqualToString:@"user-growth.leapmotor.com"] || [h isEqualToString:@"user-growth.leapmotor.cn"]
         || [h hasSuffix:@".leapmotor.cn"] || [h hasSuffix:@".leapmotor.com"];
  return ok ? s : nil;
}

static NSDictionary *LPCheckInQueryLuckyDraw(NSString *token) {
  NSDictionary *headers = LPCheckInAuthHeaders(token, @"POST");
  NSInteger s1 = 0, s2 = 0;
  NSDictionary *home = LPCheckInRequest(@"POST", LPCheckInSignHomepageURL, headers, @"", &s1) ?: @{};
  NSDictionary *check = LPCheckInRequest(@"POST", LPCheckInCheckLotteryURL, headers, @"", &s2) ?: @{};
  if (s1 == 401 || s2 == 401) return @{@"login": @YES};

  NSDictionary *h = LPCheckInFlat(home);
  NSDictionary *signInfo = LPCheckInFlat(h[@"signInfo"]);
  NSInteger days = MAX([LPString(h[@"continuousSignInDays"]) integerValue],
                       MAX([LPString(signInfo[@"signContinuousCount"]) integerValue],
                           [LPString(h[@"signContinuousCount"]) integerValue]));
  BOOL hasChance = LPCheckInCode200(check) && LPCheckInIsTrue(check[@"data"]);
  if (!hasChance) return @{@"hasChance": @NO, @"days": @(days)};

  NSString *lotteryURL = nil, *label = @"";
  BOOL hasTags = NO;
  NSArray *rewardList = [h[@"rewardList"] isKindOfClass:[NSArray class]] ? h[@"rewardList"] : @[];
  for (id item in rewardList) {
    NSDictionary *reward = LPCheckInFlat(item);
    NSDictionary *draw = LPCheckInFlat(reward[@"luckyDraw"]);
    NSMutableDictionary *merged = [reward mutableCopy];
    [merged addEntriesFromDictionary:draw];
    for (NSString *key in @[@"lotteryUrl", @"luckyDrawLink", @"lotteryLink", @"url", @"link"]) {
      NSString *u = LPCheckInOfficialURL(merged[key]);
      if (u) { lotteryURL = u; label = LPString(merged[@"label"]) ?: @""; hasTags = LPCheckInIsTrue(merged[@"hasTags"]); break; }
    }
    if (lotteryURL) break;
  }
  if (!lotteryURL && [signInfo[@"luckyDrawDtoList"] isKindOfClass:[NSArray class]]) {
    for (id item in signInfo[@"luckyDrawDtoList"]) {
      NSDictionary *d = LPCheckInFlat(item);
      for (NSString *key in @[@"lotteryUrl", @"luckyDrawLink", @"lotteryLink", @"url", @"link"]) {
        NSString *u = LPCheckInOfficialURL(d[key]);
        if (u) { lotteryURL = u; label = LPString(d[@"label"]) ?: @""; hasTags = LPCheckInIsTrue(d[@"hasTags"]); break; }
      }
      if (lotteryURL) break;
    }
  }
  if (lotteryURL && label.length && !hasTags) {
    NSString *encoded = [label stringByAddingPercentEncodingWithAllowedCharacters:[NSCharacterSet URLQueryAllowedCharacterSet]];
    if (encoded) LPCheckInRequest(@"POST", LPCheckInUserTagsURL, headers, [@"label=" stringByAppendingString:encoded], nil);
  }
  return @{
    @"hasChance": @YES,
    @"days": @(days),
    @"url": lotteryURL ?: LPCheckInFallbackDrawURL,
    @"label": label
  };
}

@interface LPCheckInNavProxy : NSObject
@property (nonatomic, weak) WKWebView *web;
@property (nonatomic, weak) UIViewController *page;
- (void)goBack:(id)sender;
- (void)close:(id)sender;
@end

@implementation LPCheckInNavProxy
- (void)goBack:(id)sender {
  if (self.web.canGoBack) [self.web goBack];
  else [self.page dismissViewControllerAnimated:YES completion:nil];
}
- (void)close:(id)sender {
  [self.page dismissViewControllerAnimated:YES completion:^{
    gLPWindow.hidden = NO;
  }];
}
@end

static LPCheckInNavProxy *LPCheckInActiveNavProxy = nil;

static void LPCheckInPresentDrawPage(NSString *urlString, NSDictionary *identity) {
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *top = LPCheckInTopViewController();
    if (!top) return;
    gLPWindow.hidden = YES;
    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    WKUserContentController *cc = [[WKUserContentController alloc] init];
    [cc addUserScript:[[WKUserScript alloc] initWithSource:LPCheckInIdentityScript(identity)
                                             injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                          forMainFrameOnly:NO]];
    [cc addUserScript:[[WKUserScript alloc] initWithSource:LPCheckInDrawJS
                                             injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                          forMainFrameOnly:NO]];
    cfg.userContentController = cc;
    WKWebView *web = [[WKWebView alloc] initWithFrame:CGRectZero configuration:cfg];
    web.translatesAutoresizingMaskIntoConstraints = NO;
    UIViewController *page = [[UIViewController alloc] init];
    page.title = [urlString isEqualToString:LPCheckInFallbackDrawURL] ? @"每日签到" : @"幸运大抽奖";
    page.view.backgroundColor = [UIColor systemBackgroundColor];
    [page.view addSubview:web];
    [NSLayoutConstraint activateConstraints:@[
      [web.topAnchor constraintEqualToAnchor:page.view.topAnchor],
      [web.bottomAnchor constraintEqualToAnchor:page.view.bottomAnchor],
      [web.leadingAnchor constraintEqualToAnchor:page.view.leadingAnchor],
      [web.trailingAnchor constraintEqualToAnchor:page.view.trailingAnchor]
    ]];
    LPCheckInNavProxy *proxy = [[LPCheckInNavProxy alloc] init];
    proxy.web = web;
    proxy.page = page;
    LPCheckInActiveNavProxy = proxy;
    page.navigationItem.leftBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"返回"
        style:UIBarButtonItemStylePlain target:proxy action:@selector(goBack:)];
    page.navigationItem.rightBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"关闭"
        style:UIBarButtonItemStylePlain target:proxy action:@selector(close:)];
    UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:page];
    nav.modalPresentationStyle = UIModalPresentationFullScreen;
    [top presentViewController:nav animated:YES completion:^{
      [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:LPCheckInWithSRApp(urlString)]]];
    }];
  });
}



#pragma mark - Daily check-in & lucky draw scheduler

static BOOL LPCheckInInFlight = NO;
static NSTimeInterval LPCheckInLastTrigger = 0;
static NSTimer *LPCheckInMidnightTimer = nil;

static void LPCheckInInstallMidnightTimer(void) {
  [LPCheckInMidnightTimer invalidate];
  NSCalendar *cal = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
  cal.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:8 * 3600];
  NSDate *now = [NSDate date];
  NSDateComponents *comp = [cal components:NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay fromDate:now];
  comp.day += 1; comp.hour = 0; comp.minute = 0; comp.second = 5;
  NSDate *next = [cal dateFromComponents:comp];
  NSTimeInterval wait = MAX(60.0, [next timeIntervalSinceDate:now]);
  LPCheckInMidnightTimer = [NSTimer scheduledTimerWithTimeInterval:wait repeats:NO block:^(NSTimer *t) {
    LPCheckInInstallMidnightTimer();
    LPCheckInSchedule(NO);
  }];
}

static BOOL LPCheckInPendingForce = NO;

static void LPCheckInFlushStatus(void) {
  void (^flush)(void) = ^{
    LPOverlayController *vc = (LPOverlayController *)gLPWindow.rootViewController;
    if (vc && vc.panel && !vc.panel.hidden) [vc sendStatus];
  };
  if ([NSThread isMainThread]) flush();
  else dispatch_async(dispatch_get_main_queue(), flush);
}

static void LPCheckInSetStatus(NSString *status, NSString *detail) {
  NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
  [ud setObject:LPCheckInTodayBeijing() forKey:kLPCheckInDay];
  [ud setObject:status ?: @"" forKey:kLPCheckInStatus];
  if (detail) [ud setObject:detail forKey:kLPCheckInDetail];
  [ud synchronize];
  LPCheckInFlushStatus();
}

static void LPCheckInFinish(BOOL forceAgain) {
  LPCheckInInFlight = NO;
  if (forceAgain || LPCheckInPendingForce) {
    LPCheckInPendingForce = NO;
    LPCheckInSchedule(YES);
  }
}

static void LPCheckInSchedule(BOOL force) {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
    BOOL enabled = [ud objectForKey:kLPCheckInEnabled] ? [ud boolForKey:kLPCheckInEnabled] : YES;
    if (!enabled) return;
    if ([UIApplication sharedApplication].applicationState != UIApplicationStateActive) return;
    if (LPCheckInInFlight) {
      if (force) {
        LPCheckInPendingForce = YES;
        LPCheckInSetStatus(@"checking", @"已有检查进行中，完成后再执行一次");
      }
      return;
    }
    NSTimeInterval now = [[NSDate date] timeIntervalSince1970];
    if (!force && now - LPCheckInLastTrigger < 20.0) return;
    LPCheckInLastTrigger = now;
    LPCheckInSetStatus(@"checking", force ? @"手动检查中" : @"自动检查中");
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((force ? 0.3 : 3.0) * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if ([UIApplication sharedApplication].applicationState != UIApplicationStateActive) return;
      dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        LPCheckInRun();
      });
    });
  });
}

static void LPCheckInRun(void) {
  if (LPCheckInInFlight) return;
  LPCheckInInFlight = YES;
  NSString *day = LPCheckInTodayBeijing();
  NSDictionary *auth = LPCheckInCredAuth();
  NSString *token = LPString(auth[@"token"]) ?: LPString(auth[@"newAuth"][@"accessToken"]);
  if (!token.length) {
    LPCheckInLog(@"未读取到官方登录态，跳过");
    LPCheckInSetStatus(@"login", @"未读取到官方登录态（rawAuth 为空）");
    LPCheckInFinish(NO);
    return;
  }
  LPCheckInLog(@"开始检查 account=%@ tokenLen=%ld", LPMask(auth[@"accountId"]), (long)token.length);
  NSDictionary *identity = LPCheckInIdentity(auth);
  BOOL expired = NO;
  NSString *detail = @"";
  BOOL didSign = LPCheckInSigned(token, &expired, &detail);
  if (expired) {
    LPCheckInLog(@"官方网关返回 401，等待重新登录");
    LPCheckInSetStatus(@"login", detail);
    LPCheckInFinish(NO);
    return;
  }
  if (!didSign && [detail containsString:@"无响应"]) {
    LPCheckInLog(@"官方网关无响应: %@", detail);
    LPCheckInSetStatus(@"offline", detail);
    LPCheckInFinish(NO);
    return;
  }
  NSString *status = didSign ? @"already-signed" : @"unsigned";
  if (!didSign) {
    __block NSString *result = @"manual";
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_main_queue(), ^{
      LPCheckInRunner *runner = [[LPCheckInRunner alloc] initWithIdentity:identity completion:^(NSString *state) {
        result = state ?: @"manual";
        dispatch_semaphore_signal(sem);
      }];
      LPCheckInActiveRunner = runner;
      [runner start];
    });
    long wait = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(45.0 * NSEC_PER_SEC)));
    if (wait != 0) {
      dispatch_async(dispatch_get_main_queue(), ^{ [LPCheckInActiveRunner finish:@"timeout"]; });
      result = @"timeout";
    }
    LPCheckInActiveRunner = nil;
    LPCheckInLog(@"签到页结果: %@", result);
    detail = [NSString stringWithFormat:@"%@ · 签到页 %@", detail, result];
    if ([result isEqualToString:@"signed"] || [result isEqualToString:@"submitted"]) {
      didSign = LPCheckInSigned(token, &expired, &detail);
      status = didSign ? @"done" : @"unconfirmed";
    } else if ([result isEqualToString:@"manual"]) {
      status = @"manual-captcha";
    } else {
      status = result;
    }
  }
  LPCheckInSetStatus(status, detail);
  LPCheckInLog(@"签到状态: %@ (%@)", status, detail);

  BOOL drawEnabled = [NSUserDefaults.standardUserDefaults objectForKey:kLPDrawEnabled]
      ? [NSUserDefaults.standardUserDefaults boolForKey:kLPDrawEnabled] : YES;
  if (!drawEnabled || [[NSUserDefaults.standardUserDefaults stringForKey:kLPDrawShownDay] isEqualToString:day]) {
    LPCheckInFinish(NO);
    return;
  }
  NSDictionary *draw = LPCheckInQueryLuckyDraw(token);
  if ([draw[@"login"] boolValue]) {
    LPCheckInFinish(NO);
    return;
  }
  if ([draw[@"hasChance"] boolValue]) {
    LPCheckInLog(@"具备抽奖资格（连签 %@ 天），打开官方抽奖页", draw[@"days"] ?: @"?");
    [NSUserDefaults.standardUserDefaults setObject:day forKey:kLPDrawShownDay];
    LPCheckInPresentDrawPage(LPString(draw[@"url"]) ?: LPCheckInFallbackDrawURL, identity);
  } else {
    LPCheckInLog(@"今日无抽奖资格（连签 %@ 天）", draw[@"days"] ?: @"?");
  }
  LPCheckInFlushStatus();
  LPCheckInFinish(NO);
}

#pragma mark - Install / lifecycle

static void LPInstallOverlayUnsafe(void);

static void LPInstallOverlay(void) {
  if (![NSThread isMainThread]) {
    dispatch_async(dispatch_get_main_queue(), ^{ LPInstallOverlay(); });
    return;
  }
  @try {
    LPInstallOverlayUnsafe();
  } @catch (NSException *e) {
    NSLog(@"[LeapInject] LPInstallOverlay exception: %@", e);
  }
}

static void LPInstallOverlayUnsafe(void) {
  UIWindowScene *scene = nil;
  for (UIScene *s in UIApplication.sharedApplication.connectedScenes) {
    if (s.activationState == UISceneActivationStateForegroundActive && [s isKindOfClass:[UIWindowScene class]]) {
      scene = (UIWindowScene *)s;
      break;
    }
  }
  if (!scene) return;
  if (!gLPWindow) {
    gLPWindow = [[LPOverlayWindow alloc] initWithWindowScene:scene];
    gLPWindow.windowLevel = UIWindowLevelAlert + 100;
    gLPWindow.backgroundColor = [UIColor clearColor];
    gLPWindow.opaque = NO;
    gLPWindow.rootViewController = [[LPOverlayController alloc] init];
    gLPWindow.hidden = NO;
  } else if (gLPWindow.windowScene != scene) {
    gLPWindow.windowScene = scene;
  }
}

static void LPAutoSyncIfNeeded(void) {
  NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
  NSString *base = LPString([ud stringForKey:kLPBase]) ?: @"";
  NSString *secret = LPString([ud stringForKey:kLPSecret]) ?: @"";
  BOOL autoSync = [ud objectForKey:kLPAuto] ? [ud boolForKey:kLPAuto] : YES;
  if (!autoSync || base.length < 8 || secret.length < 8) return;
  NSTimeInterval now = [[NSDate date] timeIntervalSince1970];
  if (now - gLastAutoSync < 20) return;
  gLastAutoSync = now;
  LPSyncNow(^(NSDictionary *result) {
    LPOverlayController *vc = (LPOverlayController *)gLPWindow.rootViewController;
    if (vc && vc.panel && !vc.panel.hidden) {
      [vc showToast:result[@"message"] ?: @""];
      [vc sendSyncResult:result];
      [vc sendStatus];
    }
    if ([result[@"ok"] boolValue]) LPCheckInSchedule(NO);
  });
}

static void LPInstallExitHook(void);
static void LPInstallSvcExitPatch(void);
static void LPAtExitLogger(void);

__attribute__((constructor))
static void LPLoad(void) {
  @autoreleasepool {
    NSString *ver = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"";
    NSLog(@"[LeapInject] loaded into official app %@", ver);
    LPInstallExitHook();
    // 注意：不能在这里运行时改写 JGBSDK 的 __TEXT 代码页（inline svc SYS_exit 补丁）。
    // 23:52 实测（05a2b64 版 dylib）：exit hook 打完日志后进程直接 SIGBUS（wait4 (2,10,10)），
    // 说明 App Store 签名的代码页在 iOS 上不可写（vm_protect/mprotect 失败或写入即总线错误）。
    // 70 处 svc exit 改为在 pack_injected_ipa.py 里对 IPA 内二进制做离线修补（安装时 TrollStore 重签）。
    // LPInstallSvcExitPatch();
    atexit(LPAtExitLogger);
    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    [nc addObserverForName:UIApplicationDidFinishLaunchingNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LPInstallOverlay();
        LPCheckInInstallMidnightTimer();
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          LPAutoSyncIfNeeded();
          LPCheckInSchedule(NO);
        });
      });
    }];
    [nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LPInstallOverlay();
        LPCheckInInstallMidnightTimer();
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          LPAutoSyncIfNeeded();
          LPCheckInSchedule(NO);
        });
      });
    }];
    dispatch_async(dispatch_get_main_queue(), ^{
      [NSTimer scheduledTimerWithTimeInterval:300.0 repeats:YES block:^(NSTimer *timer) {
        LPAutoSyncIfNeeded();
      }];
      LPCheckInInstallMidnightTimer();
      // 兜底：即使错过 DidFinishLaunching 通知，启动后 2.5 秒也尝试挂载悬浮球
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LPInstallOverlay();
      });
    });
  }
}

#pragma mark - Self-exit diagnostics (exit / _exit interpose)

// 实测官方 1.22.78 在本机加载本 dylib 后：`[LeapInject] loaded into official app 1.22.78` 能打印出来，
// 但进程随后主动退出（系统日志 RBSProcessExitContext| voluntary，wait4 status=256 即 exit(1)），
// 不是崩溃也没有 .ips —— 典型的安全组件（如 JGBSDK 的越狱/Frida/注入检测）调用 exit(1)。
//
// 这里用 dyld interpose 拦截 exit / _exit：先把调用栈和已加载镜像写进系统日志（爱思实时日志可见），
// 然后只把「调用退出的那个线程」永久挂起，不真正结束进程：
//   1) 能拿到是谁（哪个镜像/函数）调用的 exit；
//   2) 如果检测跑在后台线程，主线程会继续跑，App 反而可能正常进入界面。
// 需要正式退出时删掉这段 interpose 即可。

#import <execinfo.h>
#import <mach-o/dyld.h>
#import <unistd.h>

static void LPLogExitBacktrace(NSString *tag, int status) {
  void *frames[64];
  int n = backtrace(frames, 64);
  char **syms = backtrace_symbols(frames, n);
  NSMutableString *m = [NSMutableString stringWithFormat:
    @"[LeapInject] %@ status=%d thread=%@\n", tag, status, [NSThread isMainThread] ? @"main" : @"bg"];
  if (syms) {
    for (int i = 0; i < n; i++) [m appendFormat:@"  #%d %s\n", i, syms[i] ? syms[i] : "?"];
    free(syms);
  }
  NSArray<NSString *> *callStack = [NSThread callStackSymbols];
  if (callStack.count) {
    [m appendString:@"  callStackSymbols:/n"];
    for (NSString *line in callStack) [m appendFormat:@"    %@\n", line];
  }
  uint32_t cnt = _dyld_image_count();
  [m appendFormat:@"  dyld images=%u:", cnt];
  for (uint32_t i = 0; i < cnt; i++) {
    const char *nm = _dyld_get_image_name(i);
    const struct mach_header_64 *hdr = (const struct mach_header_64 *)_dyld_get_image_header(i);
    [m appendFormat:@"\n    [%u] %s hdr=%p slide=%ld", i, nm ? nm : "?", hdr, (long)_dyld_get_image_vmaddr_slide(i)];
  }
  NSLog(@"%@", m);
}

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
extern int syscall(int, ...);

static void LPExitSpy(int status) {
  if (status == 0) syscall(1, status);   // SYS_exit（arm64 Darwin = 1）：正常退出放行
  @autoreleasepool { LPLogExitBacktrace(@"exit() intercepted", status); }
  for (;;) sleep(3600);
}

static void LPExitSpyFast(int status) {
  if (status == 0) syscall(1, status);
  @autoreleasepool { LPLogExitBacktrace(@"_exit() intercepted", status); }
  for (;;) sleep(3600);
}
#pragma clang diagnostic pop

__attribute__((used)) static struct {
  const void *replacement;
  const void *replacee;
} _lpinject_interpose_exit __attribute__((section("__DATA,__interpose"))) = {
  (const void *)&LPExitSpy, (const void *)&exit
};

__attribute__((used)) static struct {
  const void *replacement;
  const void *replacee;
} _lpinject_interpose__exit __attribute__((section("__DATA,__interpose"))) = {
  (const void *)&LPExitSpyFast, (const void *)&_exit
};

#pragma mark - 按符号名定位 exit / _exit 的 GOT 槽并改写（bind/lazy bind + chained fixups）

// 2026-12-31 23:29 实测（7c964f4 版）：13 images bind-parsed，但 realExit/real_exit 仍是 0x0：
//   - JGBSDK 的 `_exit`（Mach-O 符号名，即 C 的 exit）在 **lazy bind** 表里，constructor 时该槽还是
//     __stub_helper 地址（尚未 lazy bind），不是真实函数；
//   - 主程序 1.22.78 已改用 LC_DYLD_CHAINED_FIXUPS，纯 bind opcode 扫描覆盖不到；
//   - dlopen+dlsym 拿到的又被本 dylib 的 __interpose 换成了自己的 spy。
// 改为「按符号名找槽、不依赖槽里当前的值」：
//   1) classic LC_DYLD_INFO：走 bind + lazy bind opcode，符号名 `_exit`（C exit）→ LPExitSpy，
//      `__exit`（C _exit）→ LPExitSpyFast；
//   2) LC_DYLD_CHAINED_FIXUPS：读 imports 找到同名 ordinal，再沿指针链找到绑定槽，同样改写；
//   3) 本包 16 个镜像都是 arm64（subtype 0，无 PAC），直接写裸指针即可。
// spy：status==0 直接 syscall(SYS_exit) 放行；非 0 打印 backtrace + 只挂起调用线程。

#import <string.h>
#import <sys/mman.h>
#import <mach-o/loader.h>
#import <mach-o/dyld.h>
#import <execinfo.h>

#ifndef LC_DYLD_CHAINED_FIXUPS
#define LC_DYLD_CHAINED_FIXUPS 0x80000034
#endif

struct lp_chained_fixups_header {
  uint32_t fixups_version;
  uint32_t starts_offset;
  uint32_t imports_offset;
  uint32_t symbols_offset;
  uint32_t imports_count;
  uint32_t imports_format;
  uint32_t symbols_format;
};

struct lp_chained_starts_in_image {
  uint32_t seg_count;
  uint32_t seg_info_offset[1];
};

struct lp_chained_starts_in_segment {
  uint32_t size;
  uint16_t page_size;
  uint16_t pointer_format;
  uint64_t segment_offset;
  uint32_t max_valid_pointer;
  uint16_t page_count;
  uint16_t page_start[1];
};

static int gPatchedExit = 0;
static int gPatchedUnder = 0;
static int gPatchFail = 0;
static int gChainedSkipped = 0;

static void LPPatchExitSlot(uintptr_t slotAddr, BOOL isUnder) {
  const long pageSize = sysconf(_SC_PAGESIZE);          // iOS arm64 上 16384
  uintptr_t page = slotAddr & ~(uintptr_t)(pageSize - 1);
  if (mprotect((void *)page, (size_t)pageSize, PROT_READ | PROT_WRITE) != 0) { gPatchFail++; return; }
  *(void **)slotAddr = (void *)(isUnder ? &LPExitSpyFast : &LPExitSpy);
  if (isUnder) gPatchedUnder++; else gPatchedExit++;
}

// Mach-O 符号名带前导下划线：C `exit` → `_exit`，C `_exit` → `__exit`
static BOOL LPSymbolIsExit(const char *sym, BOOL *isUnder) {
  if (!sym) return NO;
  if (strcmp(sym, "_exit") == 0) { *isUnder = NO; return YES; }
  if (strcmp(sym, "__exit") == 0) { *isUnder = YES; return YES; }
  return NO;
}

static uint64_t LPReadULEB(const uint8_t **pp) {
  uint64_t result = 0; int bit = 0; const uint8_t *p = *pp;
  while (true) {
    uint8_t b = *p++;
    result |= ((uint64_t)(b & 0x7f)) << bit;
    if (!(b & 0x80)) break;
    bit += 7;
    if (bit >= 64) break;
  }
  *pp = p;
  return result;
}

static void LPWalkClassicBinds(const struct mach_header_64 *mh, const struct dyld_info_command *di,
                               const uint64_t *segVm, int segCount, uint64_t textVm) {
  if (!di->bind_size && !di->lazy_bind_size) return;
  const uintptr_t slide = (uintptr_t)mh - (uintptr_t)textVm;
  for (int pass = 0; pass < 2; pass++) {
    const uint8_t *p = (const uint8_t *)mh + (pass == 0 ? di->bind_off : di->lazy_bind_off);
    const uint8_t *end = p + (pass == 0 ? di->bind_size : di->lazy_bind_size);
    if (p >= end) continue;
    uint32_t segIdx = 0; uint64_t segOff = 0; const char *sym = NULL;
    BOOL haveSym = NO;
    while (p < end) {
      uint8_t b = *p++;
      uint8_t op = b & 0xF0, imm = b & 0x0F;
      if (op == 0x00) {                                   // DONE
        if (pass == 0) break;
        sym = NULL; haveSym = NO;
        continue;
      }
      if (op == 0x10) { /* SET_DYLIB_ORDINAL_IMM */ }
      else if (op == 0x20) { (void)LPReadULEB(&p); }
      else if (op == 0x30) { /* SET_DYLIB_SPECIAL_IMM */ }
      else if (op == 0x40) {                              // SET_SYMBOL_TRAILING_FLAGS_IMM
        sym = (const char *)p;
        while (p < end && *p) p++;
        if (p < end) p++;
        haveSym = YES;
      }
      else if (op == 0x50) { /* SET_TYPE_IMM */ }
      else if (op == 0x60) { (void)LPReadULEB(&p); }      // SET_ADDEND_SLEB
      else if (op == 0x70) { segIdx = imm; segOff = LPReadULEB(&p); }
      else if (op == 0x80) { segOff += LPReadULEB(&p); }
      else if (op == 0x90 || op == 0xA0 || op == 0xB0 || op == 0xC0) {
        uint32_t count = 1; uint64_t skip = 0;
        if (op == 0xA0) skip = LPReadULEB(&p);
        else if (op == 0xB0) skip = (uint64_t)imm * 8;
        else if (op == 0xC0) { count = (uint32_t)LPReadULEB(&p); skip = LPReadULEB(&p); }
        BOOL isUnder = NO;
        BOOL hit = haveSym && LPSymbolIsExit(sym, &isUnder);
        if (hit && segIdx < (uint32_t)segCount && segVm[segIdx] >= textVm) {
          uint64_t stride = 8 + skip;
          for (uint32_t c = 0; c < count; c++) {
            uintptr_t slot = slide + (uintptr_t)segVm[segIdx] + (uintptr_t)(segOff + (uint64_t)c * stride);
            LPPatchExitSlot(slot, isUnder);
          }
        }
        segOff += (uint64_t)count * (8 + skip);
      }
      else break;
    }
  }
}

// chained fixups 的槽在 dyld 加载时已被改写成「已解析的真实指针」，链上的 ordinal 编码已消失，
// 所以必须在**磁盘文件**里走链拿槽偏移，再按 `mh + 偏移` 改运行时的槽。
// （本包主程序 __DATA_CONST 里恰好两个：`__exit` → 0xb4e41c8、`_exit` → 0xb4e46c0。）
static void LPWalkChainedFixupsFile(const char *path, const struct mach_header_64 *runtimeMh) {
  NSString *nspath = [NSString stringWithUTF8String:path];
  if (!nspath.length) return;
  NSData *data = [NSData dataWithContentsOfFile:nspath options:NSDataReadingMappedIfSafe error:nil];
  if (!data || data.length < sizeof(struct mach_header_64)) return;
  const uint8_t *file = (const uint8_t *)data.bytes;
  const struct mach_header_64 *fmh = (const struct mach_header_64 *)file;
  if (fmh->magic != MH_MAGIC_64) return;
  const struct lp_chained_fixups_header *fh = NULL;
  const struct load_command *lc = (const struct load_command *)((const char *)fmh + sizeof(struct mach_header_64));
  for (uint32_t j = 0; j < fmh->ncmds && lc->cmdsize >= 8; j++) {
    if (lc->cmd == LC_DYLD_CHAINED_FIXUPS) {
      uint32_t dataoff = ((const struct linkedit_data_command *)lc)->dataoff;
      if ((uint64_t)dataoff + sizeof(struct lp_chained_fixups_header) <= data.length)
        fh = (const struct lp_chained_fixups_header *)(file + dataoff);
      break;
    }
    lc = (const struct load_command *)((const char *)lc + lc->cmdsize);
  }
  if (!fh) return;
  const uint8_t *base = (const uint8_t *)fh;
  if (fh->imports_format != 1 && fh->imports_format != 2 && fh->imports_format != 3) return;
  uint32_t hitOrd[64]; BOOL hitUnder[64]; int nHits = 0;
  for (uint32_t k = 0; k < fh->imports_count && nHits < 64; k++) {
    uint32_t nameOff = 0;
    if (fh->imports_format == 1 || fh->imports_format == 2) {
      uint64_t at = fh->imports_offset + (uint64_t)k * 4;
      if (at + 4 > data.length) break;
      uint32_t v = *(const uint32_t *)(base + at);
      nameOff = v >> 9;
    } else {
      uint64_t at = fh->imports_offset + (uint64_t)k * 8;
      if (at + 8 > data.length) break;
      uint64_t v = *(const uint64_t *)(base + at);
      nameOff = (uint32_t)((v >> 17) & 0xFFFFFF);
    }
    uint64_t noff = (uint64_t)fh->symbols_offset + nameOff;
    if (noff >= data.length) continue;
    const char *nm = (const char *)(base + noff);
    BOOL isUnder = NO;
    if (LPSymbolIsExit(nm, &isUnder)) { hitOrd[nHits] = k; hitUnder[nHits] = isUnder; nHits++; }
  }
  if (!nHits) return;
  const struct lp_chained_starts_in_image *sii = (const struct lp_chained_starts_in_image *)(base + fh->starts_offset);
  if (sii->seg_count > 64) return;
  for (uint32_t si = 0; si < sii->seg_count; si++) {
    uint32_t infoOff = sii->seg_info_offset[si];
    if (!infoOff) continue;
    const struct lp_chained_starts_in_segment *ss =
      (const struct lp_chained_starts_in_segment *)(base + fh->starts_offset + infoOff);
    if (ss->pointer_format != 0 && ss->pointer_format != 2) { gChainedSkipped++; continue; }
    for (uint32_t pg = 0; pg < ss->page_count; pg++) {
      uint16_t ps = ss->page_start[pg];
      if (ps == 0xFFFF) continue;                         // DYLD_CHAINED_PTR_START_NONE
      if (ps & 0x8000) continue;                          // 多段链（极少见）跳过
      uint64_t offInImage = ss->segment_offset + (uint64_t)pg * ss->page_size + (ps & 0x7FFF);
      for (;;) {
        if (offInImage + 8 > (uint64_t)data.length) break;
        uint64_t val = *(const uint64_t *)(file + offInImage);
        uint32_t nxt = (uint32_t)((val >> 51) & 0xFFF);
        if (val & (1ULL << 63)) {                         // bind
          uint32_t ordn = (uint32_t)(val & 0xFFFFFF);
          for (int h = 0; h < nHits; h++) {
            if (hitOrd[h] == ordn) {
              LPPatchExitSlot((uintptr_t)runtimeMh + (uintptr_t)offInImage, hitUnder[h]);
              break;
            }
          }
        }
        if (nxt == 0) break;
        offInImage += (uint64_t)nxt * 4;                  // DYLD_CHAINED_PTR_64(_OFFSET) 步长 4 字节
      }
    }
  }
}

static void LPInstallExitHook(void) {
  NSString *bundlePath = [[NSBundle mainBundle] bundlePath] ?: @"";
  NSString *bundlePathPrivate = [@"/private" stringByAppendingString:bundlePath];
  uint32_t cnt = _dyld_image_count();
  int appImages = 0, classic = 0, chained = 0;
  for (uint32_t i = 0; i < cnt; i++) {
    const char *nm = _dyld_get_image_name(i);
    if (!nm) continue;
    NSString *name = [NSString stringWithUTF8String:nm];
    if (![name hasPrefix:bundlePath] && ![name hasPrefix:bundlePathPrivate]) continue;
    if ([name rangeOfString:@"LeapInject"].location != NSNotFound) continue;   // 不动自己
    const struct mach_header_64 *mh = (const struct mach_header_64 *)_dyld_get_image_header(i);
    if (!mh || mh->magic != MH_MAGIC_64) continue;
    if ((mh->cpusubtype & 0x00FFFFFF) != 0) continue;    // arm64e 的槽带 PAC，跳过
    appImages++;
    uint64_t segVm[64]; int segCount = 0; uint64_t textVm = 0;
    const struct dyld_info_command *di = NULL;
    BOOL hasChained = NO;
    const struct load_command *lc = (const struct load_command *)((const char *)mh + sizeof(struct mach_header_64));
    for (uint32_t j = 0; j < mh->ncmds && lc->cmdsize >= 8; j++) {
      if (lc->cmd == LC_SEGMENT_64 && segCount < 64) {
        const struct segment_command_64 *seg = (const struct segment_command_64 *)lc;
        segVm[segCount++] = seg->vmaddr;
        if (strcmp(seg->segname, "__TEXT") == 0) textVm = seg->vmaddr;
      } else if (lc->cmd == LC_DYLD_INFO_ONLY || lc->cmd == LC_DYLD_INFO) {
        di = (const struct dyld_info_command *)lc;
      } else if (lc->cmd == LC_DYLD_CHAINED_FIXUPS) {
        hasChained = YES;
      }
      lc = (const struct load_command *)((const char *)lc + lc->cmdsize);
    }
    if (di) { classic++; LPWalkClassicBinds(mh, di, segVm, segCount, textVm); }
    if (hasChained) { chained++; LPWalkChainedFixupsFile(nm, mh); }
  }
  NSLog(@"[LeapInject] exit hook: patchedExit=%d patchedUnder=%d fail=%d in %d app images (classic=%d chained=%d skippedFmt=%d)",
        gPatchedExit, gPatchedUnder, gPatchFail, appImages, classic, chained, gChainedSkipped);
}

static void LPAtExitLogger(void) {
  @autoreleasepool { LPLogExitBacktrace(@"[LeapInject] atexit handler (exit() 路径)", -1); }
}

#pragma mark - JGBSDK 用 svc #0x80 内联 SYS_exit(1) 的修补

// 2026-12-31 23:39 实测（43b42c0 版）：exit hook 日志 patchedExit=2 patchedUnder=1 fail=0，
// 但进程仍 wait4 status=256 退出，且没有任何 intercepted 日志。
// 静态分析 JGBSDK.framework：它根本不调用 libc 的 exit/_exit，而是 70 处内联
//     mov x0, #1 ; mov w16, #1 ; svc #0x80        ; arm64 Darwin x16=1=SYS_exit, x0=1
// 直接进内核退出，绕过一切 GOT / interpose 改写（这就是 why 之前全部 hook 都没命中的原因）。
// svc 后紧跟编译器为 noreturn 生成的占位块
//     mov x1,#0 ; mov sp,x1 ; mov x29,x1 ; mov x30,x1 ; ret
// 只把 svc 改成 nop 会掉进 mov sp,#0 直接崩，所以按上下文把 svc 改写成跳过退出分支的跳转：
//   a) 前面是 b.cond target（检测失败分支）→ 改 `b target`（走正常路径）
//   b) 前面是 b target 且 target 在 __stubs/__stub_helper（函数 epilogue 已恢复 x29/x30 的尾调用）→ 改 `ret`
//   c) 前面是 b target（函数内，跳过 exit 块到正常路径）→ 改 `b target`
//   d) 前面是 ret（整块是独立 exit(1) thunk）→ 改 `ret`

#import <mach/mach.h>
#import <libkern/OSCacheControl.h>

// iOS SDK 的 <mach/mach_vm.h> 是 #error unsupported，不能 include。
// vm_protect 由 libsystem_kernel 导出（mach trap 包装），这里显式声明原型；
// VM_PROT_COPY 让内核给代码页做 COW 私有副本，从而能写 __TEXT（不改签名页）。
extern kern_return_t vm_protect(vm_map_t target_task, vm_address_t address, vm_size_t size,
                                boolean_t set_maximum, vm_prot_t new_protection);
#ifndef VM_PROT_COPY
#define VM_PROT_COPY 0x10
#endif

static int gSvcHits = 0, gSvcBranch = 0, gSvcRet = 0, gSvcUnresolved = 0, gSvcWriteFail = 0;

static BOOL LPInsIsRet(uint32_t w)   { return (w & 0xFFFFFC1Fu) == 0xD65F0000u; }
static BOOL LPInsIsB(uint32_t w)     { return (w & 0xFC000000u) == 0x14000000u; }
static BOOL LPInsIsBCond(uint32_t w) { return (w & 0xFF000010u) == 0x54000000u; }
static BOOL LPInsIsBL(uint32_t w)    { return (w & 0xFC000000u) == 0x94000000u; }

static BOOL LPWriteCodeWord(uint32_t *addr, uint32_t word) {
  const long pageSize = sysconf(_SC_PAGESIZE);
  uintptr_t page = (uintptr_t)addr & ~(uintptr_t)(pageSize - 1);
  BOOL viaVm = NO;
  if (vm_protect(mach_task_self(), (vm_address_t)page, (vm_size_t)pageSize, FALSE,
                 VM_PROT_READ | VM_PROT_WRITE | VM_PROT_COPY) == KERN_SUCCESS) {
    viaVm = YES;
  } else if (mprotect((void *)page, (size_t)pageSize, PROT_READ | PROT_WRITE | PROT_EXEC) != 0) {
    gSvcWriteFail++;
    return NO;
  }
  *addr = word;
  sys_icache_invalidate((void *)page, (size_t)pageSize);
  if (viaVm) vm_protect(mach_task_self(), (vm_address_t)page, (vm_size_t)pageSize, FALSE, VM_PROT_READ | VM_PROT_EXECUTE);
  else mprotect((void *)page, (size_t)pageSize, PROT_READ | PROT_EXEC);
  return YES;
}

static void LPPatchSvcExitsInImage(const struct mach_header_64 *mh, const char *imgName) {
  uintptr_t textStart = 0, textEnd = 0;
  uintptr_t stubLo = 0, stubHi = 0;
  const struct load_command *lc = (const struct load_command *)((const char *)mh + sizeof(struct mach_header_64));
  for (uint32_t j = 0; j < mh->ncmds && lc->cmdsize >= 8; j++) {
    if (lc->cmd == LC_SEGMENT_64) {
      const struct segment_command_64 *seg = (const struct segment_command_64 *)lc;
      if (strcmp(seg->segname, "__TEXT") == 0) {
        const struct section_64 *sect = (const struct section_64 *)(seg + 1);
        for (uint32_t k = 0; k < seg->nsects; k++, sect++) {
          uintptr_t a = (uintptr_t)mh + (uintptr_t)(sect->addr - seg->vmaddr);
          if (strcmp(sect->sectname, "__text") == 0) {
            textStart = a;
            textEnd = a + (uintptr_t)sect->size;
          } else if (strcmp(sect->sectname, "__stubs") == 0 || strcmp(sect->sectname, "__stub_helper") == 0) {
            if (!stubLo || a < stubLo) stubLo = a;
            if (a + (uintptr_t)sect->size > stubHi) stubHi = a + (uintptr_t)sect->size;
          }
        }
      }
    }
    lc = (const struct load_command *)((const char *)lc + lc->cmdsize);
  }
  if (!textStart || textEnd <= textStart) return;
  int hits = 0, branchN = 0, retN = 0;
  for (uintptr_t p = textStart; p + 4 <= textEnd; p += 4) {
    if (*(const uint32_t *)p != 0xD4001001u) continue;                 // svc #0x80
    if (p < textStart + 8) continue;
    uint32_t p1 = *(const uint32_t *)(p - 4);
    uint32_t p2 = *(const uint32_t *)(p - 8);
    BOOL isExit = (p1 == 0x52800030u || p1 == 0xD2800030u ||               // mov w16/x16, #1
                   p2 == 0x52800030u || p2 == 0xD2800030u);
    if (!isExit) continue;
    hits++;
    uintptr_t q = p - 8;
    BOOL done = NO;
    for (int step = 0; step < 12 && q >= textStart + 4; step++, q -= 4) {
      uint32_t ins = *(const uint32_t *)q;
      if (LPInsIsBCond(ins)) {
        int32_t imm = (int32_t)((ins >> 5) & 0x7FFFF);
        if (imm & 0x40000) imm -= 0x80000;
        uintptr_t target = (uintptr_t)((int64_t)q + (int64_t)imm * 4);
        int64_t delta = (int64_t)target - (int64_t)p;
        if (delta % 4 == 0 && delta >= -(1LL << 27) && delta < (1LL << 27)) {
          uint32_t nw = 0x14000000u | (uint32_t)((delta >> 2) & 0x03FFFFFFu);
          if (LPWriteCodeWord((uint32_t *)p, nw)) branchN++;
        }
        done = YES;
        break;
      }
      if (LPInsIsB(ins)) {
        int32_t imm = (int32_t)(ins & 0x3FFFFFF);
        if (imm & 0x2000000) imm -= 0x4000000;
        uintptr_t target = (uintptr_t)((int64_t)q + (int64_t)imm * 4);
        if (stubLo && target >= stubLo && target < stubHi) {
          if (LPWriteCodeWord((uint32_t *)p, 0xD65F03C0u)) retN++;
        } else {
          int64_t delta = (int64_t)target - (int64_t)p;
          if (delta % 4 == 0 && delta >= -(1LL << 27) && delta < (1LL << 27)) {
            uint32_t nw = 0x14000000u | (uint32_t)((delta >> 2) & 0x03FFFFFFu);
            if (LPWriteCodeWord((uint32_t *)p, nw)) branchN++;
          }
        }
        done = YES;
        break;
      }
      if (LPInsIsRet(ins)) {
        if (LPWriteCodeWord((uint32_t *)p, 0xD65F03C0u)) retN++;
        done = YES;
        break;
      }
      if (LPInsIsBL(ins)) continue;   // x30 可能被 bl 改写：继续往前找包住这段的 b.cond
    }
    if (!done) gSvcUnresolved++;
  }
  gSvcHits += hits;
  gSvcBranch += branchN;
  gSvcRet += retN;
  if (hits) {
    NSLog(@"[LeapInject] svc-exit %s: hits=%d patched=%d (branch=%d ret=%d)",
          imgName, hits, branchN + retN, branchN, retN);
  }
}

static void LPInstallSvcExitPatch(void) {
  NSString *bundlePath = [[NSBundle mainBundle] bundlePath] ?: @"";
  NSString *bundlePathPrivate = [@"/private" stringByAppendingString:bundlePath];
  uint32_t cnt = _dyld_image_count();
  int scanned = 0;
  for (uint32_t i = 0; i < cnt; i++) {
    const char *nm = _dyld_get_image_name(i);
    if (!nm) continue;
    NSString *name = [NSString stringWithUTF8String:nm];
    if (![name hasPrefix:bundlePath] && ![name hasPrefix:bundlePathPrivate]) continue;
    if ([name rangeOfString:@"LeapInject"].location != NSNotFound) continue;
    const struct mach_header_64 *mh = (const struct mach_header_64 *)_dyld_get_image_header(i);
    if (!mh || mh->magic != MH_MAGIC_64) continue;
    scanned++;
    LPPatchSvcExitsInImage(mh, nm);
  }
  NSLog(@"[LeapInject] svc-exit hook: hits=%d patched=%d (branch=%d ret=%d) unresolved=%d writeFail=%d in %d app images",
        gSvcHits, gSvcBranch + gSvcRet, gSvcBranch, gSvcRet, gSvcUnresolved, gSvcWriteFail, scanned);
}
