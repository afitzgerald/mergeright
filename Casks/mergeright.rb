require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.12"
  sha256 "da4474cac447130708d4da294c5e3d0056853f87ec175c2796e73c774b960580"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/802541437",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
