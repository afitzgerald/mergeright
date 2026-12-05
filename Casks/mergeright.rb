require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.25"
  sha256 "a76b6cf917b1996a84ecac7f97c9cf4da1b28879a0a47f999bc5d938de10059b"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/838329209",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
