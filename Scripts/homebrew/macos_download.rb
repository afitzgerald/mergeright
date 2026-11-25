require "download_strategy"

class MergeRightDownloadStrategy < CurlDownloadStrategy
  def _fetch(url:, resolved_url:, timeout:)
    command!(HOMEBREW_PREFIX/"bin/gh", args: ["release", "download", "mac-v#{version}",
                          "--repo", "afitzgerald/mergeright-tauri",
                          "--pattern", "MergeRight-#{version}-arm64.zip",
                          "--output", temporary_path, "--clobber"], timeout:)
  end
end
