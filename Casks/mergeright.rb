require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.5"
  sha256 "8198db5181e7b2973f9a8e6488040c2a42e871916bd54cab7faeb5ff681a7dcd"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/798892470",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
