require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.19"
  sha256 "fcd2990fb0c5b170b856f15cf02544d6e48949e4bc683dfc6f3ce2d24ce1a1d7"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/818780922",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
