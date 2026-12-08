require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.2.0"
  sha256 "c60b9386f4c12bb8cba157b3de0babdbcda9dd80c4c5991b67679bd158b58304"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/848733445",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
