require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.6"
  sha256 "8fdd089c2df6de277bc87c3b2ad5eb2c003136081f47cfbb1e6c9500056a06c0"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/799000292",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
