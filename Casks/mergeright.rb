require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.2.1"
  sha256 "f7c9b28252affabb0b76547c2022aa81c573b091d676314c44c69af84befc8bb"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/852667745",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
