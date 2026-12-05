use std::{
    collections::HashMap,
    hash::Hash,
    sync::Mutex,
    time::{Duration, Instant},
};

/// How long `keeping_expired` caches keep an expired entry readable through `last`.
const KEEP_EXPIRED: Duration = Duration::from_secs(86_400);

/// A process-wide map whose entries expire.
pub(crate) struct TtlCache<K, V> {
    entries: Mutex<HashMap<K, (Instant, V)>>,
    keep_expired: Duration,
}

impl<K: Eq + Hash, V: Clone> TtlCache<K, V> {
    /// Expired entries are dropped.
    pub(crate) fn new() -> Self {
        Self { entries: Mutex::new(HashMap::new()), keep_expired: Duration::ZERO }
    }

    /// Expired entries stay readable through `last` for a day, so a failed refresh can fall
    /// back to the previous answer.
    pub(crate) fn keeping_expired() -> Self {
        Self { entries: Mutex::new(HashMap::new()), keep_expired: KEEP_EXPIRED }
    }

    /// The value while it has not expired.
    pub(crate) fn fresh(&self, key: &K) -> Option<V> {
        let cache = self.entries.lock().ok()?;
        let (expires, value) = cache.get(key)?;
        (Instant::now() < *expires).then(|| value.clone())
    }

    /// The value, expired or not.
    pub(crate) fn last(&self, key: &K) -> Option<V> {
        self.entries.lock().ok()?.get(key).map(|(_, value)| value.clone())
    }

    pub(crate) fn put(&self, key: K, value: V, ttl: Duration) {
        if let Ok(mut cache) = self.entries.lock() {
            let now = Instant::now();
            cache.retain(|_, (expires, _)| now.saturating_duration_since(*expires) <= self.keep_expired);
            cache.insert(key, (now + ttl, value));
        }
    }

    pub(crate) fn retain(&self, keep: impl Fn(&K) -> bool) {
        if let Ok(mut cache) = self.entries.lock() {
            cache.retain(|key, _| keep(key));
        }
    }

    #[cfg(test)]
    pub(crate) fn remove(&self, key: &K) {
        if let Ok(mut cache) = self.entries.lock() {
            cache.remove(key);
        }
    }
}

/// An opaque cache scope for an account id or a token: entries can be grouped and dropped by
/// it without storing the value itself.
pub(crate) fn scope(value: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(value)[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_entries_stay_readable_as_the_last_value() {
        let cache = TtlCache::keeping_expired();
        cache.put("rules", 1, Duration::ZERO);
        assert_eq!(cache.fresh(&"rules"), None);
        assert_eq!(cache.last(&"rules"), Some(1));
        cache.put("teams", 2, Duration::from_secs(60));
        assert_eq!(cache.fresh(&"teams"), Some(2));
        cache.retain(|key| *key != "teams");
        assert_eq!(cache.last(&"teams"), None);
        assert_eq!(scope("a").len(), 16);
        let dropping = TtlCache::new();
        dropping.put("alerts", 1, Duration::ZERO);
        std::thread::sleep(Duration::from_millis(1));
        dropping.put("other", 2, Duration::from_secs(60));
        assert_eq!(dropping.last(&"alerts"), None, "plain caches drop expired entries");
        assert_ne!(scope("a"), scope("b"));
    }
}
