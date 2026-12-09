require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.2.2"
  sha256 "04bc43e0c6f160ce9e1ec13a8e8963f8058eecdf72489b000a2f4d9f77a51582"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/854008684",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
