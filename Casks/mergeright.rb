require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.4"
  sha256 "078c46b3fc56fc6079fb79691cf2c7f6ba52f91b4fbca0108af32526808fc4c9"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/798831469",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
