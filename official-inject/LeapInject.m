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

@interface LPOverlayController : UIViewController <WKScriptMessageHandler, WKNavigationDelegate>
@property (nonatomic, strong) UIButton *floatButton;
@property (nonatomic, strong) UIView *panel;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) UILabel *toast;
@property (nonatomic, assign) BOOL moved;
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
  if (!self.panel) [self buildPanel];
  self.panel.hidden = NO;
  [self loadHome];
}

- (void)closePanel {
  self.panel.hidden = YES;
  [self.webView endEditing:YES];
}

- (void)buildPanel {
  UIView *panel = [[UIView alloc] initWithFrame:self.view.bounds];
  panel.backgroundColor = [UIColor whiteColor];
  panel.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self.view addSubview:panel];
  self.panel = panel;

  UIView *bar = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 0, 0)];
  bar.translatesAutoresizingMaskIntoConstraints = NO;
  bar.backgroundColor = [UIColor colorWithRed:0.97 green:0.98 blue:0.98 alpha:1.0];
  [panel addSubview:bar];

  UIButton *close = [UIButton buttonWithType:UIButtonTypeSystem];
  close.translatesAutoresizingMaskIntoConstraints = NO;
  [close setTitle:@"关闭" forState:UIControlStateNormal];
  close.titleLabel.font = [UIFont systemFontOfSize:15 weight:UIFontWeightMedium];
  [close addTarget:self action:@selector(closePanel) forControlEvents:UIControlEventTouchUpInside];
  [bar addSubview:close];

  UILabel *title = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 0, 0)];
  title.translatesAutoresizingMaskIntoConstraints = NO;
  title.text = @"零控 · 记录与统计";
  title.font = [UIFont boldSystemFontOfSize:16];
  title.textColor = [UIColor colorWithWhite:0.1 alpha:1];
  title.textAlignment = NSTextAlignmentCenter;
  [bar addSubview:title];

  UIButton *sync = [UIButton buttonWithType:UIButtonTypeSystem];
  sync.translatesAutoresizingMaskIntoConstraints = NO;
  [sync setTitle:@"同步凭据" forState:UIControlStateNormal];
  sync.titleLabel.font = [UIFont systemFontOfSize:15 weight:UIFontWeightMedium];
  [sync addTarget:self action:@selector(onSyncButton) forControlEvents:UIControlEventTouchUpInside];
  [bar addSubview:sync];

  WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
  cfg.userContentController = [[WKUserContentController alloc] init];
  [cfg.userContentController addScriptMessageHandler:self name:@"leapInject"];
  cfg.allowsInlineMediaPlayback = YES;
  WKWebView *web = [[WKWebView alloc] initWithFrame:CGRectMake(0, 0, 0, 0) configuration:cfg];
  web.translatesAutoresizingMaskIntoConstraints = NO;
  web.navigationDelegate = self;
  web.backgroundColor = [UIColor whiteColor];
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
  NSDictionary *payload = @{
    @"config": [self configDict],
    @"sync": @{
      @"message": gLastResult ?: @"",
      @"detail": gLastDetail ?: @"",
      @"when": gLastWhen ?: @"",
      @"busy": @(gSyncing),
      @"ok": okValue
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
  NSURL *base = [NSURL URLWithString:@"about:blank"];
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
  } else if ([action isEqualToString:@"openTracker"]) {
    [self loadTracker];
  } else if ([action isEqualToString:@"close"]) {
    [self closePanel];
  }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  if (self.webView.URL.absoluteString.length == 0 || [self.webView.URL.absoluteString isEqualToString:@"about:blank"]) {
    [self sendStatus];
  }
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
    gLPWindow = [[UIWindow alloc] initWithWindowScene:scene];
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
  });
}

static void LPInstallExitHook(void);
static void LPAtExitLogger(void);

__attribute__((constructor))
static void LPLoad(void) {
  @autoreleasepool {
    NSString *ver = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"";
    NSLog(@"[LeapInject] loaded into official app %@", ver);
    LPInstallExitHook();
    atexit(LPAtExitLogger);
    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    [nc addObserverForName:UIApplicationDidFinishLaunchingNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LPInstallOverlay();
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          LPAutoSyncIfNeeded();
        });
      });
    }];
    [nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        LPInstallOverlay();
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          LPAutoSyncIfNeeded();
        });
      });
    }];
    dispatch_async(dispatch_get_main_queue(), ^{
      [NSTimer scheduledTimerWithTimeInterval:300.0 repeats:YES block:^(NSTimer *timer) {
        LPAutoSyncIfNeeded();
      }];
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

static void *gRealExit = NULL;
static void *gRealUnderExit = NULL;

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
    [m appendString:@"  callStackSymbols:\n"];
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

static void LPExitSpy(int status) {
  if (status == 0 && gRealExit) ((void (*)(int))gRealExit)(status);   // 正常退出不拦
  @autoreleasepool { LPLogExitBacktrace(@"exit() intercepted", status); }
  for (;;) sleep(3600);
}

static void LPExitSpyFast(int status) {
  if (status == 0 && gRealUnderExit) ((void (*)(int))gRealUnderExit)(status);   // 正常退出不拦
  @autoreleasepool { LPLogExitBacktrace(@"_exit() intercepted", status); }
  for (;;) sleep(3600);
}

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

#pragma mark - GOT 直改拦截 exit / _exit（不依赖 __interpose）+ atexit 兜底

// 2026-12-31 23:09 实测（952cd3e 版）：`exit hook: patched=0 signed=0 ... (realExit=0x0 real_exit=0x0)` —
// dlsym(RTLD_DEFAULT,"exit") 返回的是本 dylib 的 __interpose 替换函数（SPY），RTLD_NEXT 在末尾镜像后没有
// 别的镜像，于是 realExit/realUnderExit 都是 NULL，什么都没改到；随后 JGBSDK 用 `_exit(1)` 主动退出
// （不走 exit()，所以 atexit 也没触发）。
//
// 官方包是 arm64（非 arm64e，无 PAC），GOT 槽就是普通函数指针。改为：
//   1) 解析 App 内各镜像的 LC_DYLD_INFO(_ONLY) bind 表，找到绑定到 `_exit` / `exit` 的 GOT 槽，
//      直接读槽里的当前值（dyld 已绑定好）→ 得到真实 `_exit` / `exit` 地址；
//   2) 按 16K 系统页对齐 mprotect 后把所有这些槽（以及其它段里值相同的槽）改写成 LPExitSpyFast / LPExitSpy。
// 实测 JGBSDK 的 `_exit` 槽在 __la_symbol_ptr（vmaddr 0x40438），主程序也导入了 `_exit`。

#import <dlfcn.h>
#import <string.h>
#import <sys/mman.h>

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

// 解析经典 dyld bind opcode 表，返回 `_exit` / `exit` 槽当前里的真实函数地址
static void LPScanBindOpcodesForExit(const struct mach_header_64 *mh, const struct dyld_info_command *di,
                                     const uint64_t *segVmAddrs, int segCount, uint64_t textVmAddr,
                                     void **outExit, void **outUnderExit) {
  if (!di->bind_size && !di->lazy_bind_size) return;
  for (int pass = 0; pass < 2; pass++) {
    const uint8_t *p = (const uint8_t *)mh + (pass == 0 ? di->bind_off : di->lazy_bind_off);
    const uint8_t *end = p + (pass == 0 ? di->bind_size : di->lazy_bind_size);
    if (!p || p >= end) continue;
    uint32_t segIdx = 0; uint64_t segOff = 0; const char *sym = NULL; int ordinal = 0;
    BOOL haveSym = NO;
    while (p < end) {
      uint8_t b = *p++;
      uint8_t op = b & 0xF0, imm = b & 0x0F;
      if (op == 0x00) {                                    // DONE
        if (pass == 0) break; else { sym = NULL; haveSym = NO; continue; }
      } else if (op == 0x10) ordinal = imm;
      else if (op == 0x20) ordinal = (int)LPReadULEB(&p);
      else if (op == 0x30) ordinal = (imm == 0) ? 0 : (int8_t)(0xF0 | imm);
      else if (op == 0x40) { sym = (const char *)p; while (p < end && *p) p++; if (p < end) p++; haveSym = YES; }
      else if (op == 0x50) { /* SET_TYPE_IMM */ }
      else if (op == 0x60) { (void)LPReadULEB(&p); }       // SET_ADDEND_SLEB（这里不需要 addend）
      else if (op == 0x70) { segIdx = imm; segOff = LPReadULEB(&p); }
      else if (op == 0x80) { segOff += LPReadULEB(&p); }
      else if (op == 0x90) {                              // DO_BIND
        BOOL isExit = haveSym && sym && (strcmp(sym, "exit") == 0);
        BOOL isUnder = haveSym && sym && (strcmp(sym, "_exit") == 0);
        if ((isExit || isUnder) && segIdx < (uint32_t)segCount && segVmAddrs[segIdx] >= textVmAddr) {
          uintptr_t slotAddr = (uintptr_t)mh + (segVmAddrs[segIdx] - textVmAddr) + segOff;
          void *v = *(void **)slotAddr;
          if (isExit && !*outExit) *outExit = v;
          if (isUnder && !*outUnderExit) *outUnderExit = v;
        }
        segOff += 8;
      } else if (op == 0xA0) {                            // DO_BIND_ADD_ADDR_ULEB
        uint64_t skip = LPReadULEB(&p);
        BOOL isExit = haveSym && sym && (strcmp(sym, "exit") == 0);
        BOOL isUnder = haveSym && sym && (strcmp(sym, "_exit") == 0);
        if ((isExit || isUnder) && segIdx < (uint32_t)segCount && segVmAddrs[segIdx] >= textVmAddr) {
          uintptr_t slotAddr = (uintptr_t)mh + (segVmAddrs[segIdx] - textVmAddr) + segOff;
          void *v = *(void **)slotAddr;
          if (isExit && !*outExit) *outExit = v;
          if (isUnder && !*outUnderExit) *outUnderExit = v;
        }
        segOff += 8 + skip;
      } else if (op == 0xB0) {                            // DO_BIND_ADD_ADDR_IMM_SCALED
        BOOL isExit = haveSym && sym && (strcmp(sym, "exit") == 0);
        BOOL isUnder = haveSym && sym && (strcmp(sym, "_exit") == 0);
        if ((isExit || isUnder) && segIdx < (uint32_t)segCount && segVmAddrs[segIdx] >= textVmAddr) {
          uintptr_t slotAddr = (uintptr_t)mh + (segVmAddrs[segIdx] - textVmAddr) + segOff;
          void *v = *(void **)slotAddr;
          if (isExit && !*outExit) *outExit = v;
          if (isUnder && !*outUnderExit) *outUnderExit = v;
        }
        segOff += 8 + (uint64_t)imm * 8;
      } else if (op == 0xC0) {                            // DO_BIND_ULEB_TIMES_SKIPPING_ULEB
        uint64_t cnt = LPReadULEB(&p);
        uint64_t skip = LPReadULEB(&p);
        BOOL isExit = haveSym && sym && (strcmp(sym, "exit") == 0);
        BOOL isUnder = haveSym && sym && (strcmp(sym, "_exit") == 0);
        for (uint64_t k = 0; k < cnt; k++) {
          if ((isExit || isUnder) && segIdx < (uint32_t)segCount && segVmAddrs[segIdx] >= textVmAddr) {
            uintptr_t slotAddr = (uintptr_t)mh + (segVmAddrs[segIdx] - textVmAddr) + segOff;
            void *v = *(void **)slotAddr;
            if (isExit && !*outExit) *outExit = v;
            if (isUnder && !*outUnderExit) *outUnderExit = v;
          }
          segOff += 8 + skip;
        }
      } else {
        break;   // 不认识的 opcode / THREADED，停
      }
    }
  }
}

static void LPPatchSlotsInImage(const struct mach_header_64 *mh, intptr_t slide,
                                void *realExit, void *realUnderExit,
                                int *patched, int *failedWrites) {
  const long pageSize = sysconf(_SC_PAGESIZE);          // iOS arm64 上是 16384
  const struct load_command *lc = (const struct load_command *)((const char *)mh + sizeof(struct mach_header_64));
  for (uint32_t i = 0; i < mh->ncmds; i++) {
    if (lc->cmd == LC_SEGMENT_64 && lc->cmdsize >= sizeof(struct segment_command_64)) {
      const struct segment_command_64 *seg = (const struct segment_command_64 *)lc;
      BOOL dataseg = (strcmp(seg->segname, "__DATA") == 0 ||
                      strcmp(seg->segname, "__DATA_CONST") == 0 ||
                      strcmp(seg->segname, "__AUTH_CONST") == 0 ||
                      strcmp(seg->segname, "__DATA_DIRTY") == 0);
      if (dataseg && seg->vmsize > 0) {
        uintptr_t start = (uintptr_t)(seg->vmaddr + slide);
        uintptr_t end = start + seg->vmsize;
        uintptr_t p = (start + 7) & ~(uintptr_t)7;
        for (; p + 8 <= end; p += 8) {
          void **slot = (void **)p;
          void *v = *slot;
          if (!v) continue;
          BOOL hitExit = realExit && (v == realExit);
          BOOL hitUnder = realUnderExit && (v == realUnderExit);
          if (!hitExit && !hitUnder) continue;
          uintptr_t page = p & ~(uintptr_t)(pageSize - 1);
          if (mprotect((void *)page, (size_t)pageSize, PROT_READ | PROT_WRITE) != 0) {
            (*failedWrites)++;
            continue;
          }
          *slot = (void *)(hitExit ? &LPExitSpy : &LPExitSpyFast);
          (*patched)++;
        }
      }
    }
    if (lc->cmdsize < 8) break;
    lc = (const struct load_command *)((const char *)lc + lc->cmdsize);
  }
}

static void LPInstallExitHook(void) {
  NSString *bundlePath = [[NSBundle mainBundle] bundlePath] ?: @"";
  NSString *bundlePathPrivate = [@"/private" stringByAppendingString:bundlePath];
  uint32_t cnt = _dyld_image_count();
  NSMutableString *names = [NSMutableString string];
  int appImages = 0, parsedBindImages = 0;

  // 第一步：从 App 内镜像的 classic bind 表（JGBSDK 等）读出 `exit` / `_exit` 的真实地址
  for (uint32_t i = 0; i < cnt; i++) {
    const char *nm = _dyld_get_image_name(i);
    if (!nm) continue;
    NSString *name = [NSString stringWithUTF8String:nm];
    if (![name hasPrefix:bundlePath] && ![name hasPrefix:bundlePathPrivate]) continue;
    const struct mach_header_64 *mh = (const struct mach_header_64 *)_dyld_get_image_header(i);
    if (!mh || mh->magic != MH_MAGIC_64) continue;
    appImages++;
    if ([name rangeOfString:@"JGBSDK"].location != NSNotFound) [names appendString:@"JGBSDK "];
    uint64_t segVm[64]; int segCount = 0; uint64_t textVm = 0;
    const struct dyld_info_command *di = NULL;
    const struct load_command *lc = (const struct load_command *)((const char *)mh + sizeof(struct mach_header_64));
    for (uint32_t j = 0; j < mh->ncmds && lc->cmdsize >= 8; j++) {
      if (lc->cmd == LC_SEGMENT_64 && segCount < 64) {
        const struct segment_command_64 *seg = (const struct segment_command_64 *)lc;
        segVm[segCount++] = seg->vmaddr;
        if (strcmp(seg->segname, "__TEXT") == 0) textVm = seg->vmaddr;
      } else if (lc->cmd == LC_DYLD_INFO_ONLY || lc->cmd == LC_DYLD_INFO) {
        di = (const struct dyld_info_command *)lc;
      }
      lc = (const struct load_command *)((const char *)lc + lc->cmdsize);
    }
    // 注意：dylib/framework 的 __TEXT vmaddr 通常是 0（不是 0x100000000），所以不能把 textVm==0 当作「没找到 __TEXT」。
    // 槽的运行时地址 = mh + (segVm - textVm) + segOff；textVm 为 0 时就是 mh + segVm + segOff，公式仍成立。
    if (di) {
      parsedBindImages++;
      LPScanBindOpcodesForExit(mh, di, segVm, segCount, textVm, &gRealExit, &gRealUnderExit);
    }
  }

  // 兜底：dlopen libSystem 直接 dlsym（可能被 interpose 成自己的函数，所以只在前一步没拿到时用）
  if (!gRealExit || !gRealUnderExit) {
    void *h = dlopen("/usr/lib/libSystem.B.dylib", RTLD_LAZY);
    if (!h) h = dlopen("/usr/lib/system/libsystem_c.dylib", RTLD_LAZY);
    if (h) {
      void *e = dlsym(h, "exit"), *u = dlsym(h, "_exit");
      if (e && e != (void *)&LPExitSpy && e != (void *)&LPExitSpyFast && !gRealExit) gRealExit = e;
      if (u && u != (void *)&LPExitSpy && u != (void *)&LPExitSpyFast && !gRealUnderExit) gRealUnderExit = u;
    }
  }
  if (gRealExit == (void *)&LPExitSpy || gRealExit == (void *)&LPExitSpyFast) gRealExit = NULL;
  if (gRealUnderExit == (void *)&LPExitSpy || gRealUnderExit == (void *)&LPExitSpyFast) gRealUnderExit = NULL;

  // 第二步：把所有镜像数据段里值等于真实 exit/_exit 的槽改写为拦截函数
  int patched = 0, failedWrites = 0;
  for (uint32_t i = 0; i < cnt; i++) {
    const char *nm = _dyld_get_image_name(i);
    if (!nm) continue;
    NSString *name = [NSString stringWithUTF8String:nm];
    if (![name hasPrefix:bundlePath] && ![name hasPrefix:bundlePathPrivate]) continue;
    const struct mach_header_64 *mh = (const struct mach_header_64 *)_dyld_get_image_header(i);
    if (!mh || mh->magic != MH_MAGIC_64) continue;
    // 只处理 arm64 镜像（cpusubtype 0）；arm64e 的 GOT 是带 PAC 的签名指针，写入裸地址会 PAC 校验失败
    if ((mh->cpusubtype & 0x00FFFFFF) != 0) continue;
    LPPatchSlotsInImage(mh, _dyld_get_image_vmaddr_slide(i), gRealExit, gRealUnderExit, &patched, &failedWrites);
  }
  NSLog(@"[LeapInject] exit hook: patched=%d mprotectFail=%d in %d app images (%d bind-parsed) (realExit=%p real_exit=%p page=%ld) %@",
        patched, failedWrites, appImages, parsedBindImages, gRealExit, gRealUnderExit, sysconf(_SC_PAGESIZE), names);
}

static void LPAtExitLogger(void) {
  @autoreleasepool { LPLogExitBacktrace(@"[LeapInject] atexit handler (exit() 路径)", -1); }
}
