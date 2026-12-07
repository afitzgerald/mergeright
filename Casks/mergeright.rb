require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.28"
  sha256 "635fb720c426d4d3aeea24a709412e307bd4ddb83037670b05762bc179db8c60"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/843551632",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
