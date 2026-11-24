use crate::{github::RevisionContents, rebuilt_patch::FILE_CONTENTS_LIMIT};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

#[derive(Clone, Copy)]
pub enum Kind {
    Image,
    Markdown,
}

impl Kind {
    pub fn for_file(file: &Value) -> Option<Self> {
        let path = file["path"].as_str()?;
        let (_, suffix) = path.rsplit('/').next()?.rsplit_once('.')?;
        let suffix = suffix.to_ascii_lowercase();
        match suffix.as_str() {
            "md" | "markdown" | "mdx" => Some(Self::Markdown),
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "ico" | "bmp" | "tiff" | "tif" | "heic"
            | "avif"
                if file["patch"].as_str().is_none_or(str::is_empty) =>
            {
                Some(Self::Image)
            }
            _ => None,
        }
    }

    pub fn preview(self, before: RevisionContents, after: RevisionContents) -> Value {
        let kind = match self {
            Self::Image => "image",
            Self::Markdown => "markdown",
        };
        json!({ "kind": kind, "before": self.side(before), "after": self.side(after) })
    }

    fn side(self, content: RevisionContents) -> Value {
        let bytes = match content {
            Ok(None) => return json!({"status":"absent"}),
            Ok(Some(bytes)) if bytes.len() <= FILE_CONTENTS_LIMIT => bytes,
            _ => return json!({"status":"unavailable"}),
        };
        match self {
            Self::Image => match image_mime(&bytes) {
                Some(mime) => json!({
                    "status":"ready", "mime":mime, "base64":STANDARD.encode(&bytes), "bytes":bytes.len()
                }),
                None => json!({"status":"unavailable"}),
            },
            Self::Markdown => json!({ "status":"ready", "text":String::from_utf8_lossy(&bytes) }),
        }
    }
}

pub(crate) fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [137, b'P', b'N', b'G', 13, 10, 26, 10, ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        [0, 0, 1, 0, ..] => Some("image/vnd.microsoft.icon"),
        [b'B', b'M', ..] => Some("image/bmp"),
        [b'I', b'I', 42 | 43, 0, ..] | [b'M', b'M', 0, 42 | 43, ..] => Some("image/tiff"),
        _ => image_container_mime(bytes),
    }
}

fn image_container_mime(bytes: &[u8]) -> Option<&'static str> {
    let box_size = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
    if bytes.get(4..8)? != b"ftyp" || box_size < 16 {
        return None;
    }
    let brands = bytes
        .get(8..box_size)?
        .chunks_exact(4)
        .enumerate()
        .filter_map(|(index, brand)| (index != 1).then_some(brand));
    if brands
        .clone()
        .any(|brand| matches!(brand, b"avif" | b"avis"))
    {
        Some("image/avif")
    } else if brands
        .clone()
        .any(|brand| matches!(brand, b"heic" | b"heix" | b"hevc" | b"hevx"))
    {
        Some("image/heic")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_images_whose_bytes_match_a_raster_type_reach_the_webview() {
        assert!(Kind::for_file(&json!({"path":"docs/diagram.SVG"})).is_none());
        assert!(Kind::for_file(&json!({"path":"docs/chart.png","patch":"@@ -1 +1 @@"})).is_none());
        assert_eq!(image_mime(b"<svg onload='run()'/>"), None);
        assert_eq!(image_mime(b"<!doctype html>"), None);
        assert_eq!(
            image_mime(b"\0\0\0\x18ftypmif1\0\0\0\0mif1heic"),
            Some("image/heic")
        );
        assert_eq!(
            image_mime(b"\0\0\0\x18ftypavif\0\0\0\0mif1avif"),
            Some("image/avif")
        );
    }

    #[test]
    fn preview_keeps_absence_separate_from_failure_and_ignores_over_limit_payloads() {
        let large = vec![b'x'; FILE_CONTENTS_LIMIT + 1];
        let markdown = Kind::Markdown.preview(Ok(None), Ok(Some(large)));
        assert_eq!(markdown["before"]["status"], "absent");
        assert_eq!(markdown["after"]["status"], "unavailable");
        let markdown = Kind::Markdown.preview(
            Err("offline".into()),
            Ok(Some(b"\xff# New heading".to_vec())),
        );
        assert_eq!(markdown["before"]["status"], "unavailable");
        assert_eq!(markdown["after"]["text"], "�# New heading");
    }
}
