use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Release {
    build: String,
    version: Option<String>,
    sections: Vec<Section>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Section {
    title: String,
    items: Vec<String>,
}

pub fn bundled() -> &'static [Release] {
    bundle()
        .map(|bundle| bundle.releases.as_slice())
        .unwrap_or_default()
}

pub fn bundle() -> Option<&'static Bundle> {
    static NOTES: LazyLock<Option<Bundle>> = LazyLock::new(read_bundle);
    NOTES.as_ref()
}

pub struct Bundle {
    pub build: String,
    releases: Vec<Release>,
}

impl Bundle {
    pub fn from_markdown(markdown: &str, build: String) -> Option<Self> {
        let current = build_key(&build)?;
        let mut releases = parse(markdown);
        releases.retain(|release| {
            build_key(&release.build).is_some_and(|version| version.as_slice() > &[(0, "")])
        });
        if releases.is_empty() {
            return None;
        }
        releases.retain(|release| {
            build_key(&release.build).is_some_and(|version| version <= current)
        });
        Some(Self { build, releases })
    }

    pub fn unseen(&self, seen: Option<&str>) -> Vec<&Release> {
        let Some(seen) = seen.and_then(build_key) else {
            return self
                .releases
                .iter()
                .filter(|release| release.build == self.build)
                .collect();
        };
        self.releases
            .iter()
            .filter(|release| build_key(&release.build).is_some_and(|version| version > seen))
            .collect()
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn read_bundle() -> Option<Bundle> {
    use objc2_foundation::{NSBundle, NSString};

    let bundle = NSBundle::mainBundle();
    let path = bundle.pathForResource_ofType(
        Some(&NSString::from_str("WhatsNew")),
        Some(&NSString::from_str("md")),
    )?;
    let build = bundle
        .objectForInfoDictionaryKey(&NSString::from_str("CFBundleVersion"))?
        .downcast::<NSString>()
        .ok()?;
    let notes = std::fs::read_to_string(path.to_string()).ok()?;
    Bundle::from_markdown(&notes, build.to_string())
}

/// Off Apple platforms there is no app bundle to read, so a release build compiles in its notes
/// and build number: Scripts/release.sh writes WhatsNew.md and exports XC_BUILD before building.
/// Other builds have no XC_BUILD and show no What's New, as on Apple platforms.
#[cfg(not(any(target_os = "macos", target_os = "ios")))]
fn read_bundle() -> Option<Bundle> {
    let build = option_env!("XC_BUILD").filter(|build| !build.is_empty())?;
    Bundle::from_markdown(include_str!("../../WhatsNew.md"), build.to_owned())
}

fn build_key(version: &str) -> Option<Vec<(usize, &str)>> {
    version
        .split('.')
        .map(|part| {
            if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            let digits = part.trim_start_matches('0');
            Some((digits.len(), digits))
        })
        .collect()
}

fn parse(markdown: &str) -> Vec<Release> {
    static AUTHOR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r" by @\S+ in \S+$").expect("release credit suffix"));
    let mut releases = Vec::<Release>::new();
    let mut skipping = false;
    for line in markdown.lines().map(str::trim) {
        if let Some(tag) = line.strip_prefix("# ") {
            let tag = tag.strip_prefix("build-").unwrap_or(tag);
            let (build, version) = tag.split_once(' ').unwrap_or((tag, ""));
            let version = version.trim();
            releases.push(Release {
                build: build.to_owned(),
                version: (!version.is_empty()).then(|| version.to_owned()),
                sections: Vec::new(),
            });
            skipping = false;
        } else if let Some(title) = line.strip_prefix("## ") {
            skipping = title == "New Contributors";
        } else if let Some(release) = releases.last_mut().filter(|_| !skipping) {
            if let Some(title) = line.strip_prefix("### ") {
                release.sections.push(Section {
                    title: title.to_owned(),
                    items: Vec::new(),
                });
            } else if let Some(item) = line.strip_prefix("* ").or_else(|| line.strip_prefix("- ")) {
                if item.starts_with("**Full Changelog**:") {
                    continue;
                }
                if release.sections.is_empty() {
                    release.sections.push(Section {
                        title: String::new(),
                        items: Vec::new(),
                    });
                }
                release
                    .sections
                    .last_mut()
                    .unwrap()
                    .items
                    .push(AUTHOR.replace(item, "").into_owned());
            }
        }
    }
    for release in &mut releases {
        release.sections.retain(|section| !section.items.is_empty());
    }
    releases.retain(|release| !release.sections.is_empty());
    releases
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_notes_keep_user_facing_sections_only_through_the_running_build() {
        let markdown = include_str!("../../tests/fixtures/whats-new.md");
        let notes = Bundle::from_markdown(markdown, "1297".into())
            .unwrap()
            .releases;
        assert_eq!(
            notes
                .iter()
                .map(|release| release.build.as_str())
                .collect::<Vec<_>>(),
            ["1297", "910"]
        );
        assert_eq!(notes[0].version.as_deref(), Some("0.1.3"));
        assert_eq!(notes[1].version, None);
        assert_eq!(notes[0].sections.len(), 2);
        assert_eq!(notes[0].sections[0].title, "New");
        assert_eq!(
            notes[0].sections[0].items[0],
            "See **bold text**, `code` and [the guide](https://example.test/guide)"
        );
        assert_eq!(notes[0].sections[1].title, "Fixed");
        assert_eq!(notes[1].sections[0].title, "");
        assert_eq!(notes[1].sections[0].items, ["One older change"]);
        assert_eq!(
            Bundle::from_markdown(markdown, "1296".into())
                .unwrap()
                .releases
                .len(),
            1
        );
        assert!(Bundle::from_markdown(markdown, "909".into())
            .unwrap()
            .releases
            .is_empty());
        assert!(Bundle::from_markdown(markdown, "".into()).is_none());
        assert!(Bundle::from_markdown("", "1297".into()).is_none());
    }

    #[test]
    fn unseen_notes_show_only_this_build_on_first_launch_or_the_skipped_history() {
        let markdown = include_str!("../../tests/fixtures/whats-new.md");
        let bundle = Bundle::from_markdown(markdown, "1297".into()).unwrap();
        let versions = |seen| {
            bundle
                .unseen(seen)
                .into_iter()
                .map(|release| release.build.as_str())
                .collect::<Vec<_>>()
        };
        assert_eq!(versions(None), ["1297"]);
        assert_eq!(versions(Some("909")), ["1297", "910"]);
        assert_eq!(versions(Some("910")), ["1297"]);
        assert!(versions(Some("1297")).is_empty());
        let internal = Bundle::from_markdown(markdown, "1296".into()).unwrap();
        assert!(internal.unseen(None).is_empty());
        assert_eq!(internal.unseen(Some("909"))[0].build, "910");
    }
}
