require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.27"
  sha256 "7e6a517f6a47c1b3d71866c5d9591da7560cb43029d62a542f1c9727fda897ea"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/841910916",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
