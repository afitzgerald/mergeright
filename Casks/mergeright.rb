require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.7"
  sha256 "78cf55f157bc8c993582b2c7af86db0912747bc9ddb9ee6a815032b43662fa8e"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/799116729",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
