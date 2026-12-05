require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.24"
  sha256 "20e585bb3d8fb83b26617e15426f1589a56e8dd7511cbf7fee5297c2ed546a7d"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/837428052",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
