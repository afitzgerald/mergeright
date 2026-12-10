#import <WebKit/WebKit.h>
#include <stdlib.h>

// The Reduce Transparency bridge (src-tauri/src/reduce_transparency.m, shared by the Mac and iPhone):
// the attribute reaches the open page at once and every later document, and the newest setting wins.
void mergeright_apply_reduce_transparency(WKWebView *web, bool reduce);

@interface Loads : NSObject <WKNavigationDelegate>
@property BOOL done;
@end
@implementation Loads
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation { self.done = YES; }
@end

static void spin(BOOL (^until)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:20];
    while (!until()) {
        if ([deadline timeIntervalSinceNow] < 0) { NSLog(@"Timed out"); exit(1); }
        [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    }
}

static void load(WKWebView *web, Loads *loads) {
    loads.done = NO;
    [web loadHTMLString:@"<!doctype html><title>t</title>" baseURL:[NSURL URLWithString:@"https://app.example.test/"]];
    spin(^{ return loads.done; });
}

static void expect(WKWebView *web, NSString *expected, NSString *step) {
    __block id value = nil;
    __block BOOL answered = NO;
    [web evaluateJavaScript:@"document.documentElement.dataset.transparency ?? 'none'" completionHandler:^(id result, NSError *error) {
        value = error ? error.localizedDescription : result;
        answered = YES;
    }];
    spin(^{ return answered; });
    if (![value isEqual:expected]) { NSLog(@"%@: expected %@, got %@", step, expected, value); exit(1); }
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)
            configuration:[WKWebViewConfiguration new]];
        Loads *loads = [Loads new];
        web.navigationDelegate = loads;
        load(web, loads);
        expect(web, @"none", @"before");
        mergeright_apply_reduce_transparency(web, true);
        expect(web, @"reduce", @"the open page");
        load(web, loads);
        expect(web, @"reduce", @"after a reload");
        mergeright_apply_reduce_transparency(web, false);
        expect(web, @"none", @"turned off on the open page");
        load(web, loads);
        expect(web, @"none", @"turned off after a reload");
        mergeright_apply_reduce_transparency(web, true);
        load(web, loads);
        expect(web, @"reduce", @"turned on again after a reload");
    }
    return 0;
}
