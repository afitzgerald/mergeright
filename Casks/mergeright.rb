require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.13"
  sha256 "267eee2e238881cf1a49dd2e34083e7d4a2f1f0b8bce9f1cf4dcfb6196df4aba"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/802978211",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
