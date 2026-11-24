#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import "Platform.h"

extern void start_app(void);
extern void mergeright_ios_start(void);

static void (*taoConnectScene)(id, SEL, UIScene *, UISceneSession *, UISceneConnectionOptions *);

void mergeright_ios_adopt_scene(void *rawScene) {
    UIScene *scene = (__bridge UIScene *)rawScene;
    Class delegate = NSClassFromString(@"TaoSceneDelegate");
    if (delegate != Nil && ![scene.delegate isKindOfClass:delegate]) {
        // A scene restored from the previous version still sends events to its original delegate.
        scene.delegate = [[delegate alloc] init];
    }
}

static void connectScene(id<UISceneDelegate> delegate, SEL selector, UIScene *scene,
                         UISceneSession *session, UISceneConnectionOptions *options) {
    taoConnectScene(delegate, selector, scene, session, options);
    if (options.URLContexts.count != 0) {
        [delegate scene:scene openURLContexts:options.URLContexts];
    }
}

void mergeright_ios_install_scene_links(void) {
    // Tao drops the initial URL contexts but handles subsequent ones. See tao#1248.
    Class delegate = NSClassFromString(@"TaoSceneDelegate");
    Method method = class_getInstanceMethod(delegate, @selector(scene:willConnectToSession:options:));
    if (method != NULL && [delegate instancesRespondToSelector:@selector(scene:openURLContexts:)]) {
        taoConnectScene = (typeof(taoConnectScene))method_setImplementation(method, (IMP)connectScene);
    }
}

int main(void) {
    mergeright_ios_start();
    start_app();
    return 0;
}
