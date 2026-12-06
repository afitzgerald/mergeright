require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.26"
  sha256 "18a01a1754d1a45922670680a83a4cb25e33c8730472af8265d91f14bfb88e2d"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/841129343",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
