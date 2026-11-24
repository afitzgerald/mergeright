use std::cell::RefCell;

use block2::DynBlock;
use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, AnyThread, DefinedClass,
};
use objc2_foundation::{
    NSArray, NSBundle, NSDate, NSDateFormatter, NSDateFormatterStyle, NSDictionary, NSObject,
    NSObjectProtocol, NSString,
};
use objc2_user_notifications::{
    UNMutableNotificationContent, UNNotification, UNNotificationDefaultActionIdentifier,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{desktop::raise_window, engine::Engine};

const PULL_REQUEST_KEY: &str = "pullRequest";

pub(crate) fn request(notice: &Value) -> Option<Retained<UNNotificationRequest>> {
    let title = notice["title"].as_str()?;
    let body = notice["body"].as_str()?;
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    let subtitle = notice["since"].as_i64().map(|since| {
        let date = NSDate::dateWithTimeIntervalSince1970(since as f64);
        let time = NSDateFormatter::localizedStringFromDate_dateStyle_timeStyle(
            &date,
            NSDateFormatterStyle::NoStyle,
            NSDateFormatterStyle::ShortStyle,
        );
        format!("Happened after {time}")
    });
    content.setSubtitle(&NSString::from_str(subtitle.as_deref().unwrap_or_default()));
    if let Some(thread) = notice["thread"].as_str() {
        content.setThreadIdentifier(&NSString::from_str(thread));
    }
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    if let Some(id) = notice["id"].as_str() {
        let key = NSString::from_str(PULL_REQUEST_KEY);
        let id = NSString::from_str(id);
        let info = NSDictionary::from_slices(&[&*key], &[&*id]);
        // Both strings are property-list objects and are valid notification metadata.
        unsafe { content.setUserInfo(info.cast_unchecked()) };
    }
    let key = notice["key"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    Some(
        UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&key),
            &content,
            None,
        ),
    )
}

thread_local! {
    // UserNotifications keeps only a weak reference to its delegate.
    static DELEGATE: RefCell<Option<Retained<NotificationDelegate>>> = const { RefCell::new(None) };
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "MergeRightNotificationDelegate"]
    #[ivars = AppHandle]
    struct NotificationDelegate;

    unsafe impl NSObjectProtocol for NotificationDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present_notification(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            complete: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            complete.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn notification_response(
            &self,
            center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            complete: &DynBlock<dyn Fn()>,
        ) {
            // The exported constant is an immutable NSString owned by UserNotifications.
            if *response.actionIdentifier() == *unsafe { UNNotificationDefaultActionIdentifier } {
                let request = response.notification().request();
                let key = NSString::from_str(PULL_REQUEST_KEY);
                if let Some(id) = request
                    .content()
                    .userInfo()
                    .objectForKey(&key)
                    .and_then(|value| value.downcast::<NSString>().ok())
                {
                    show_pull_request(self.ivars(), &id.to_string());
                }
                center.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(
                    &[request.identifier()],
                ));
            }
            complete.call(());
        }
    }
);

fn show_pull_request(app: &AppHandle, id: &str) {
    let Ok(mut link) = url::Url::parse("mergeright-tauri://pr/") else {
        return;
    };
    let Ok(mut path) = link.path_segments_mut() else {
        return;
    };
    path.pop_if_empty().push(id);
    drop(path);
    if let Some(engine) = app.try_state::<Engine>().map(|state| state.inner().clone()) {
        tauri::async_runtime::spawn(async move { engine.resolve_link(link).await });
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || raise_window(&handle));
}

pub fn initialize(app: &AppHandle) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let this = NotificationDelegate::alloc().set_ivars(app.clone());
    // NSObject's initializer does not replace the allocated object.
    let delegate: Retained<NotificationDelegate> = unsafe { msg_send![super(this), init] };
    UNUserNotificationCenter::currentNotificationCenter()
        .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    DELEGATE.with(|stored| stored.replace(Some(delegate)));
}
