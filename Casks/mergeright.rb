require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.3"
  sha256 "81fb9c688ccc1021993ada10be1e03576633778abd7d73e800f0ca8ab6abf2af"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/796555459",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
