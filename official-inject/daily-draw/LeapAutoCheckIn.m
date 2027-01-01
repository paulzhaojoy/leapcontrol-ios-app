// LeapAutoCheckIn.dylib — 独立每日签到 / 连续 7 日抽奖资格自动弹窗插件
//
// 注入官方零跑 App（arm64 iOS 15+）后自动执行：
//   1. 从官方登录管理器读取当前账号 token（与 LeapInject.dylib 完全独立，无符号冲突）；
//   2. 前置条件检查：官方 App 必须已修补 JGBSDK 内联 svc SYS_exit(1)（pack_injected_ipa.py 已处理）；
//   3. 前台启动 / 回前台 / 跨零点时，先查官方网关 h5-info 的 signInState；
//   4. 未签到则用隐藏 WKWebView 打开官方签到页，注入 LMGetID1 身份桥，点击「签到」按钮，
//      遇极验验证码立即停止转人工（不绕过风控），完成后回网关复核；
//   5. 签到完成后查询官方 check-lottery 资格，有资格且当天未弹过时，以原生全屏页打开
//      官方幸运大抽奖 H5（带 sr=app 与身份桥），自动点击一次抽奖按钮。
//
// 开关（官方 App 的 NSUserDefaults，默认全部开启）：
//   LDAutoCheckIn.enabled      BOOL  总开关
//   LDAutoCheckIn.drawEnabled  BOOL  签到后自动抽奖开关
//   LDAutoCheckIn.lastCheckDay NSString  最近一次完成签到流程的北京日期
//   LDAutoCheckIn.lastDrawDay  NSString  最近一次自动弹抽奖页的北京日期
//   LDAutoCheckIn.lastStatus   NSString  最近一次状态摘要（便于爱思实时日志排查）
//
// 日志前缀：[LDAutoCheckIn]

#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

static NSString *const LDGateway = @"https://app-front-gateway.leapmotor.cn/app-usergrow/";
static NSString *const LDH5InfoURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-growth/h5-info";
static NSString *const LDSignHomepageURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/sign-homepage-info";
static NSString *const LDCheckLotteryURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/check-lottery";
static NSString *const LDUserTagsURL = @"https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/yz-user-tags";
static NSString *const LDCheckInPageURL = @"https://apptec.leapmotor.com/lpv/user-level/my-level.html?APPFullScreen=true";
static NSString *const LDFallbackDrawURL = @"https://user-growth.leapmotor.com/sign-in?APPFullScreen=true";

static NSString *const LDEnabledKey = @"LDAutoCheckIn.enabled";
static NSString *const LDDrawEnabledKey = @"LDAutoCheckIn.drawEnabled";
static NSString *const LDLastCheckKey = @"LDAutoCheckIn.lastCheckDay";
static NSString *const LDLastDrawShownKey = @"LDAutoCheckIn.lastDrawDay";
static NSString *const LDLastStatusKey = @"LDAutoCheckIn.lastStatus";

#define LDLog(fmt, ...) NSLog(@"[LDAutoCheckIn] " fmt, ##__VA_ARGS__)

#pragma mark - Objective-C runtime helpers

static id LDCall(id obj, NSString *sel) {
  if (!obj || !sel.length) return nil;
  SEL s = NSSelectorFromString(sel);
  if (!s || ![obj respondsToSelector:s]) return nil;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
  @try { return [obj performSelector:s]; }
  @catch (NSException *e) { return nil; }
#pragma clang diagnostic pop
}

static id LDKVC(id obj, NSString *key) {
  if (!obj || !key.length) return nil;
  @try { return [obj valueForKey:key]; }
  @catch (NSException *e) { return nil; }
}

static NSString *LDString(id obj) {
  if (!obj || obj == [NSNull null]) return nil;
  if ([obj isKindOfClass:[NSString class]]) {
    NSString *s = (NSString *)obj;
    return s.length ? s : nil;
  }
  if ([obj respondsToSelector:@selector(stringValue)]) {
    NSString *s = [obj stringValue];
    return s.length ? s : nil;
  }
  return nil;
}

static NSString *LDValidPhone(NSString *s) {
  if (!s) return nil;
  NSMutableString *digits = [NSMutableString string];
  for (NSUInteger i = 0; i < s.length; i++) {
    unichar c = [s characterAtIndex:i];
    if (c >= '0' && c <= '9') [digits appendFormat:@"%C", c];
  }
  if (digits.length == 13 && [digits hasPrefix:@"86"]) digits = [[digits substringFromIndex:2] mutableCopy];
  if (digits.length == 11 && [digits characterAtIndex:0] == '1') return [digits copy];
  return nil;
}

static NSString *LDMask(NSString *s) {
  if (!s || s.length < 8) return @"未读取";
  return [NSString stringWithFormat:@"%@****%@", [s substringToIndex:3], [s substringFromIndex:s.length - 4]];
}

static BOOL LDIsTrue(id v) {
  if ([v isKindOfClass:[NSNumber class]]) return [v boolValue];
  if ([v isKindOfClass:[NSString class]]) {
    NSString *s = [(NSString *)v lowercaseString];
    return [s isEqualToString:@"true"] || [s isEqualToString:@"1"];
  }
  return NO;
}

static BOOL LDCode200(id resp) {
  if (![resp isKindOfClass:[NSDictionary class]]) return NO;
  id code = ((NSDictionary *)resp)[@"code"];
  if ([code isKindOfClass:[NSNumber class]]) return [code integerValue] == 200;
  if ([code isKindOfClass:[NSString class]]) return [code integerValue] == 200;
  return NO;
}

static NSDictionary *LDFlat(id value) {
  if (![value isKindOfClass:[NSDictionary class]]) return @{};
  NSMutableDictionary *d = [(NSDictionary *)value mutableCopy];
  NSDictionary *inner = d[@"data"];
  if ([inner isKindOfClass:[NSDictionary class]]) [d addEntriesFromDictionary:inner];
  return d;
}

static NSString *LDTodayBeijing(void) {
  NSDateFormatter *f = [[NSDateFormatter alloc] init];
  f.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:8 * 3600];
  f.dateFormat = @"yyyy-MM-dd";
  return [f stringFromDate:[NSDate date]];
}

#pragma mark - Official app credential extraction (isolated LD* symbols)

static NSDictionary *LDExtractCredentials(void) {
  NSArray *clsNames = @[
    @"LMLoginToolsManager", @"LMLoginToolsManagerForLoginStateData",
    @"LMLoginToolsManagerForLoginStateManager", @"LMLoginToolsManagerForTokenRefreshAssistant",
    @"LMLoginToolsManagerForLoginTools", @"LMLoginToolsManagerForLoginAndLogout"
  ];
  NSArray *singles = @[@"shareLoginModel", @"shareInstance", @"sharedInstance", @"defaultManager"];
  NSString *oldToken = nil, *oldRefresh = nil, *oldAccount = nil, *oldPhone = nil;
  NSInteger bestScore = -1;
  for (NSString *cn in clsNames) {
    Class cls = NSClassFromString(cn);
    if (!cls) continue;
    id mgr = nil;
    for (NSString *sn in singles) {
      mgr = LDCall((id)cls, sn);
      if (mgr) break;
    }
    if (!mgr) continue;
    NSMutableArray *objs = [NSMutableArray arrayWithObject:mgr];
    id base = LDKVC(mgr, @"currentLoginBaseModel");
    if (base && base != mgr) [objs addObject:base];
    id loginDic = LDCall(mgr, @"loginInfoDic");
    if ([loginDic isKindOfClass:[NSDictionary class]]) [objs addObject:loginDic];
    for (id obj in objs) {
      NSString *t = LDString(LDCall(obj, @"token")) ?: LDString(LDKVC(obj, @"token"));
      NSString *r = LDString(LDCall(obj, @"refreshtoken")) ?: LDString(LDCall(obj, @"refreshToken"))
                    ?: LDString(LDKVC(obj, @"refreshtoken"));
      NSString *a = LDString(LDCall(obj, @"accountID")) ?: LDString(LDCall(obj, @"accountId"))
                    ?: LDString(LDCall(obj, @"userId"));
      if (!t.length && [obj isKindOfClass:[NSDictionary class]]) {
        NSDictionary *d = (NSDictionary *)obj;
        t = LDString(d[@"token"]) ?: LDString(d[@"accessToken"]);
        r = r ?: LDString(d[@"refreshToken"]) ?: LDString(d[@"refreshtoken"]);
        a = a ?: LDString(d[@"accountId"]) ?: LDString(d[@"accountID"]) ?: LDString(d[@"userId"]);
      }
      if (!t.length) continue;
      NSInteger score = 4 + (r.length ? 2 : 0) + (a.length ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        oldToken = t;
        oldRefresh = r ?: @"";
        oldAccount = a ?: @"";
      }
      NSString *ph = LDValidPhone(LDString(LDCall(obj, @"phoneNum")))
                    ?: LDValidPhone(LDString(LDCall(obj, @"phoneNumber")));
      if (!oldPhone.length && ph.length) oldPhone = ph;
      id person = LDKVC(obj, @"personInfo");
      if (!oldPhone.length && person) {
        NSString *pp = LDValidPhone(LDString(LDCall(person, @"phoneNumber")))
                      ?: LDValidPhone(LDString(LDKVC(person, @"phoneNumber")));
        if (pp.length) oldPhone = pp;
      }
      if (!oldPhone.length && [obj isKindOfClass:[NSDictionary class]]) {
        NSString *pp = LDValidPhone(LDString(((NSDictionary *)obj)[@"phone"]));
        if (pp.length) oldPhone = pp;
      }
    }
  }

  // 新网关凭据兜底
  Class lmCls = NSClassFromString(@"LMVLocalLoginManager");
  id lm = lmCls ? LDCall((id)lmCls, @"shareInstance") : nil;
  id infoMgr = LDKVC(lm, @"infoManager") ?: LDKVC(lm, @"_infoManager");
  id model = LDCall(infoMgr, @"localLocalInfo") ?: LDKVC(infoMgr, @"loginModel") ?: LDKVC(lm, @"loginModel");
  NSString *newToken = LDString(model ? LDKVC(model, @"accessToken") : nil) ?: LDString(LDCall(lm, @"token"));
  NSString *newRefresh = LDString(model ? LDKVC(model, @"refreshToken") : nil);
  NSString *newAccount = LDString(model ? LDKVC(model, @"accountId") : nil)
    ?: LDString(LDCall(lm, @"accountID"))
    ?: LDString(model ? LDKVC(model, @"originalAccountId") : nil);

  Class devCls = NSClassFromString(@"LPMDeviceIDManager");
  NSString *deviceId = LDString(devCls ? LDCall((id)devCls, @"getDeviceID") : nil)
    ?: LDString(devCls ? LDCall((id)devCls, @"getDeviceID_CreateOfNull") : nil);
  if (!oldPhone.length) {
    Class svcCls = NSClassFromString(@"LMVLocalLoginService");
    id svc = svcCls ? LDCall((id)svcCls, @"shareInstance") : nil;
    oldPhone = LDValidPhone(LDString(LDCall(svc, @"phoneNumber")));
  }

  NSString *account = oldAccount.length ? oldAccount : (newAccount ?: @"");
  NSString *token = oldToken.length ? oldToken : (newToken ?: @"");
  return @{
    @"account": account,
    @"token": token,
    @"refreshToken": oldRefresh.length ? oldRefresh : (newRefresh ?: @""),
    @"deviceID": deviceId ?: @"",
    @"phone": oldPhone ?: @""
  };
}

static NSDictionary *LDIdentityFromCredentials(NSDictionary *cred) {
  NSMutableDictionary *identity = [NSMutableDictionary dictionary];
  identity[@"LMAccID"] = cred[@"account"] ?: @"";
  identity[@"APPToken"] = cred[@"token"] ?: @"";
  identity[@"APPPlatform"] = @"ios";
  identity[@"APPVersion"] = @"1.22.78";
  identity[@"LMImei"] = cred[@"deviceID"] ?: @"";
  identity[@"env"] = @"prod";
  identity[@"hadCars"] = @YES;
  identity[@"hadCar"] = @YES;
  identity[@"hadMyselfCars"] = @YES;
  if ([cred[@"phone"] length]) identity[@"LMPhoneNum"] = cred[@"phone"];
  return identity;
}

static NSString *LDJSON(id obj) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
  return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{}";
}

#pragma mark - Network

static NSDictionary *LDRequest(NSString *method, NSString *urlString, NSDictionary *headers,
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

static NSDictionary *LDAuthHeaders(NSString *token) {
  return @{@"XFX-CDN-CROSS-NODE": token ?: @"",
           @"C-VERSIONS": @"H5",
           @"Content-Type": @"application/x-www-form-urlencoded; charset=UTF-8"};
}

static BOOL LDSigned(NSString *token, BOOL *expired) {
  if (expired) *expired = NO;
  NSInteger status = 0;
  NSDictionary *r = LDRequest(@"GET", LDH5InfoURL, LDAuthHeaders(token), nil, &status);
  if (status == 401) { if (expired) *expired = YES; return NO; }
  if (!r) return NO;
  NSDictionary *d = LDFlat(r);
  id state = d[@"signInState"];
  NSString *s = LDString(state);
  if ([s isEqualToString:@"1"]) return YES;
  if ([s isEqualToString:@"0"]) return NO;
  return NO;
}

#pragma mark - WebView helpers

static UIViewController *LDTopViewController(void) {
  UIApplication *app = [UIApplication sharedApplication];
  UIWindow *key = nil;
  for (UIWindow *w in app.windows) {
    if (w.isKeyWindow) { key = w; break; }
  }
  if (!key) key = app.windows.firstObject;
  UIViewController *vc = key.rootViewController;
  while (vc.presentedViewController) vc = vc.presentedViewController;
  if ([vc isKindOfClass:[UINavigationController class]]) {
    UINavigationController *nav = (UINavigationController *)vc;
    if (nav.topViewController) return nav.topViewController;
  }
  return vc;
}

static NSString *LDIdentityScript(NSDictionary *identity) {
  NSString *json = LDJSON(identity);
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

static NSString *const LDCheckInJS =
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

static NSString *const LDDrawJS =
  @"(function(){function notify(s){try{window.webkit.messageHandlers.LMDrawStatus.postMessage(s);}catch(e){}}"
  "function blocked(){var c=document.querySelector('.geetest_box, .geetest_panel, iframe[src*=\"geetest\"], .captcha, .verify-box');return !!(c&&c.getBoundingClientRect().height>0);}"
  "function findButton(){var nodes=document.querySelectorAll('button,a,div,span,.sign-pop-btn,.task-btn-sign');"
  "for(var i=0;i<nodes.length;i++){var el=nodes[i],r=el.getBoundingClientRect();if(r.width<40||r.height<24)continue;"
  "var t=(el.textContent||'').trim();if(!t||t.length>24)continue;"
  "if(/^(立即抽奖|去抽奖|开始抽奖|抽一次|抽签|免费抽奖|抽奖)$/.test(t))return el;}return null;}"
  "var n=0,timer=setInterval(function(){n++;if(n>60){clearInterval(timer);notify('waiting');return;}"
  "if(blocked())return;var b=findButton();if(!b)return;clearInterval(timer);notify('clicked');"
  "try{b.click();}catch(e){notify('waiting');}},500);})();";

static NSString *LDWithSRApp(NSString *urlString) {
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

@interface LDCheckInRunner : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) WKWebView *web;
@property (nonatomic, strong) NSTimer *timer;
@property (nonatomic, copy) NSString *identityJSON;
@property (nonatomic, copy) void (^completion)(NSString *state);
@property (nonatomic, assign) NSInteger ticks;
@property (nonatomic, assign) BOOL submitted;
@property (nonatomic, assign) BOOL done;
- (void)finish:(NSString *)state;
@end

static LDCheckInRunner *LDActiveRunner = nil;

@implementation LDCheckInRunner

- (instancetype)initWithIdentity:(NSDictionary *)identity completion:(void (^)(NSString *))completion {
  self = [super init];
  if (self) {
    _identityJSON = LDJSON(identity);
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
  UIViewController *top = LDTopViewController();
  if (!top) { [self finish:@"manual"]; return; }
  [top.view insertSubview:web atIndex:0];
  [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:LDCheckInPageURL]]];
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
  NSString *js = [NSString stringWithFormat:@"%@(%@,%@)", LDCheckInJS, self.identityJSON, submit];
  __weak typeof(self) weak = self;
  [self.web evaluateJavaScript:js completionHandler:^(id result, NSError *error) {
    if (weak.done) return;
    NSString *state = [result isKindOfClass:[NSString class]] ? result : @"waiting";
    if ([state isEqualToString:@"signed"] || [state isEqualToString:@"manual"]) {
      [weak finish:state];
    } else if ([state isEqualToString:@"ready"] && !weak.submitted) {
      weak.submitted = YES;
      NSString *clickJS = [NSString stringWithFormat:@"%@(%@,true)", LDCheckInJS, weak.identityJSON];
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

static NSString *LDOfficialURL(id value) {
  NSString *s = LDString(value);
  if (!s || ![s hasPrefix:@"https://"]) return nil;
  NSURL *u = [NSURL URLWithString:s];
  NSString *h = u.host.lowercaseString;
  if (!h) return nil;
  BOOL ok = [h isEqualToString:@"apptec.leapmotor.cn"] || [h isEqualToString:@"apptec.leapmotor.com"]
         || [h isEqualToString:@"user-growth.leapmotor.com"] || [h isEqualToString:@"user-growth.leapmotor.cn"]
         || [h hasSuffix:@".leapmotor.cn"] || [h hasSuffix:@".leapmotor.com"];
  return ok ? s : nil;
}

static NSDictionary *LDQueryLuckyDraw(NSString *token) {
  NSDictionary *headers = LDAuthHeaders(token);
  NSInteger s1 = 0, s2 = 0;
  NSDictionary *home = LDRequest(@"POST", LDSignHomepageURL, headers, @"", &s1) ?: @{};
  NSDictionary *check = LDRequest(@"POST", LDCheckLotteryURL, headers, @"", &s2) ?: @{};
  if (s1 == 401 || s2 == 401) return @{@"login": @YES};

  NSDictionary *h = LDFlat(home);
  NSDictionary *signInfo = LDFlat(h[@"signInfo"]);
  NSInteger days = MAX([LDString(h[@"continuousSignInDays"]) integerValue],
                       MAX([LDString(signInfo[@"signContinuousCount"]) integerValue],
                           [LDString(h[@"signContinuousCount"]) integerValue]));
  BOOL hasChance = LDCode200(check) && LDIsTrue(check[@"data"]);
  if (!hasChance) return @{@"hasChance": @NO, @"days": @(days)};

  NSString *lotteryURL = nil, *label = @"";
  BOOL hasTags = NO;
  NSArray *rewardList = [h[@"rewardList"] isKindOfClass:[NSArray class]] ? h[@"rewardList"] : @[];
  for (id item in rewardList) {
    NSDictionary *reward = LDFlat(item);
    NSDictionary *draw = LDFlat(reward[@"luckyDraw"]);
    NSMutableDictionary *merged = [reward mutableCopy];
    [merged addEntriesFromDictionary:draw];
    for (NSString *key in @[@"lotteryUrl", @"luckyDrawLink", @"lotteryLink", @"url", @"link"]) {
      NSString *u = LDOfficialURL(merged[key]);
      if (u) { lotteryURL = u; label = LDString(merged[@"label"]) ?: @""; hasTags = LDIsTrue(merged[@"hasTags"]); break; }
    }
    if (lotteryURL) break;
  }
  if (!lotteryURL && [signInfo[@"luckyDrawDtoList"] isKindOfClass:[NSArray class]]) {
    for (id item in signInfo[@"luckyDrawDtoList"]) {
      NSDictionary *d = LDFlat(item);
      for (NSString *key in @[@"lotteryUrl", @"luckyDrawLink", @"lotteryLink", @"url", @"link"]) {
        NSString *u = LDOfficialURL(d[key]);
        if (u) { lotteryURL = u; label = LDString(d[@"label"]) ?: @""; hasTags = LDIsTrue(d[@"hasTags"]); break; }
      }
      if (lotteryURL) break;
    }
  }
  if (lotteryURL && label.length && !hasTags) {
    NSString *encoded = [label stringByAddingPercentEncodingWithAllowedCharacters:[NSCharacterSet URLQueryAllowedCharacterSet]];
    if (encoded) LDRequest(@"POST", LDUserTagsURL, headers, [@"label=" stringByAppendingString:encoded], nil);
  }
  return @{
    @"hasChance": @YES,
    @"days": @(days),
    @"url": lotteryURL ?: LDFallbackDrawURL,
    @"label": label
  };
}

@interface LDNavProxy : NSObject
@property (nonatomic, weak) WKWebView *web;
@property (nonatomic, weak) UIViewController *page;
- (void)goBack:(id)sender;
- (void)close:(id)sender;
@end

@implementation LDNavProxy
- (void)goBack:(id)sender {
  if (self.web.canGoBack) [self.web goBack];
  else [self.page dismissViewControllerAnimated:YES completion:nil];
}
- (void)close:(id)sender {
  [self.page dismissViewControllerAnimated:YES completion:nil];
}
@end

static LDNavProxy *LDActiveNavProxy = nil;

static void LDPresentDrawPage(NSString *urlString, NSDictionary *identity) {
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *top = LDTopViewController();
    if (!top) return;
    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    WKUserContentController *cc = [[WKUserContentController alloc] init];
    [cc addUserScript:[[WKUserScript alloc] initWithSource:LDIdentityScript(identity)
                                             injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                          forMainFrameOnly:NO]];
    [cc addUserScript:[[WKUserScript alloc] initWithSource:LDDrawJS
                                             injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                          forMainFrameOnly:NO]];
    cfg.userContentController = cc;
    WKWebView *web = [[WKWebView alloc] initWithFrame:CGRectZero configuration:cfg];
    web.translatesAutoresizingMaskIntoConstraints = NO;
    UIViewController *page = [[UIViewController alloc] init];
    page.title = [urlString isEqualToString:LDFallbackDrawURL] ? @"每日签到" : @"幸运大抽奖";
    page.view.backgroundColor = [UIColor systemBackgroundColor];
    [page.view addSubview:web];
    [NSLayoutConstraint activateConstraints:@[
      [web.topAnchor constraintEqualToAnchor:page.view.topAnchor],
      [web.bottomAnchor constraintEqualToAnchor:page.view.bottomAnchor],
      [web.leadingAnchor constraintEqualToAnchor:page.view.leadingAnchor],
      [web.trailingAnchor constraintEqualToAnchor:page.view.trailingAnchor]
    ]];
    LDNavProxy *proxy = [[LDNavProxy alloc] init];
    proxy.web = web;
    proxy.page = page;
    LDActiveNavProxy = proxy;
    page.navigationItem.leftBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"返回"
        style:UIBarButtonItemStylePlain target:proxy action:@selector(goBack:)];
    page.navigationItem.rightBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"关闭"
        style:UIBarButtonItemStylePlain target:proxy action:@selector(close:)];
    UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:page];
    nav.modalPresentationStyle = UIModalPresentationFullScreen;
    [top presentViewController:nav animated:YES completion:^{
      [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:LDWithSRApp(urlString)]]];
    }];
  });
}

#pragma mark - Scheduler

@interface LDAutoCheckIn : NSObject
+ (void)load;
+ (void)schedule;
+ (void)run;
@end

static BOOL LDInFlight = NO;
static NSTimeInterval LDLastTrigger = 0;
static NSTimer *LDMidnightTimer = nil;

@implementation LDAutoCheckIn

+ (void)load {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    [[NSNotificationCenter defaultCenter] addObserverForName:UIApplicationDidBecomeActiveNotification
      object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
        [self schedule];
      }];
    dispatch_async(dispatch_get_main_queue(), ^{
      [self installMidnightTimer];
      [self schedule];
    });
  });
}

+ (void)installMidnightTimer {
  [LDMidnightTimer invalidate];
  NSCalendar *cal = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
  cal.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:8 * 3600];
  NSDate *now = [NSDate date];
  NSDateComponents *comp = [cal components:NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay fromDate:now];
  comp.day += 1;
  comp.hour = 0; comp.minute = 0; comp.second = 5;
  NSDate *next = [cal dateFromComponents:comp];
  NSTimeInterval wait = MAX(60.0, [next timeIntervalSinceDate:now]);
  LDMidnightTimer = [NSTimer scheduledTimerWithTimeInterval:wait repeats:NO block:^(NSTimer *t) {
    [self installMidnightTimer];
    [self schedule];
  }];
}

+ (void)schedule {
  dispatch_async(dispatch_get_main_queue(), ^{
    BOOL enabled = [[NSUserDefaults standardUserDefaults] objectForKey:LDEnabledKey]
      ? [[NSUserDefaults standardUserDefaults] boolForKey:LDEnabledKey] : YES;
    if (!enabled || LDInFlight) return;
    if ([UIApplication sharedApplication].applicationState != UIApplicationStateActive) return;
    NSTimeInterval now = [[NSDate date] timeIntervalSince1970];
    if (now - LDLastTrigger < 20.0) return;
    LDLastTrigger = now;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3.5 * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
      if ([UIApplication sharedApplication].applicationState != UIApplicationStateActive) return;
      dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        [self run];
      });
    });
  });
}

+ (void)run {
  if (LDInFlight) return;
  LDInFlight = YES;
  NSUserDefaults *ud = [NSUserDefaults standardUserDefaults];
  NSString *day = LDTodayBeijing();
  NSDictionary *cred = LDExtractCredentials();
  NSString *token = LDString(cred[@"token"]);
  if (!token.length) {
    LDLog(@"未读取到官方登录态，跳过（请先在官方 App 登录）");
    LDInFlight = NO;
    return;
  }
  LDLog(@"开始检查 account=%@ tokenLen=%ld", LDMask(cred[@"account"]), (long)token.length);
  NSDictionary *identity = LDIdentityFromCredentials(cred);
  BOOL expired = NO;
  BOOL signed = LDSigned(token, &expired);
  if (expired) {
    LDLog(@"官方网关返回 401，等待重新登录");
    [ud setObject:@"login" forKey:LDLastStatusKey];
    LDInFlight = NO;
    return;
  }
  NSString *status = signed ? @"already-signed" : @"unsigned";
  if (!signed) {
    __block NSString *result = @"manual";
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_main_queue(), ^{
      LDCheckInRunner *runner = [[LDCheckInRunner alloc] initWithIdentity:identity completion:^(NSString *state) {
        result = state ?: @"manual";
        dispatch_semaphore_signal(sem);
      }];
      LDActiveRunner = runner;
      [runner start];
    });
    long wait = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(45.0 * NSEC_PER_SEC)));
    if (wait != 0) {
      dispatch_async(dispatch_get_main_queue(), ^{
        [LDActiveRunner finish:@"timeout"];
      });
      result = @"timeout";
    }
    LDActiveRunner = nil;
    LDLog(@"签到页结果: %@", result);
    if ([result isEqualToString:@"signed"] || [result isEqualToString:@"submitted"]) {
      signed = LDSigned(token, &expired);
      status = signed ? @"done" : @"unconfirmed";
    } else if ([result isEqualToString:@"manual"]) {
      status = @"manual-captcha";
    } else {
      status = result;
    }
  }
  [ud setObject:status forKey:LDLastStatusKey];
  if (signed) [ud setObject:day forKey:LDLastCheckKey];
  LDLog(@"签到状态: %@", status);

  // 签到完成后复查官方 7 日连签抽奖资格（可单独关闭）
  BOOL drawEnabled = [ud objectForKey:LDDrawEnabledKey] ? [ud boolForKey:LDDrawEnabledKey] : YES;
  if (drawEnabled && [ud objectForKey:LDLastDrawShownKey] != nil &&
      [[ud stringForKey:LDLastDrawShownKey] isEqualToString:day]) {
    LDInFlight = NO;
    return;
  }
  if (drawEnabled) {
    NSDictionary *draw = LDQueryLuckyDraw(token);
    if ([draw[@"login"] boolValue]) {
      LDInFlight = NO;
      return;
    }
    if ([draw[@"hasChance"] boolValue]) {
      LDLog(@"具备抽奖资格（连签 %@ 天），打开官方抽奖页", draw[@"days"] ?: @"?");
      [ud setObject:day forKey:LDLastDrawShownKey];
      LDPresentDrawPage(LDString(draw[@"url"]) ?: LDFallbackDrawURL, identity);
    } else {
      LDLog(@"今日无抽奖资格（连签 %@ 天）", draw[@"days"] ?: @"?");
    }
  }
  LDInFlight = NO;
}

@end
