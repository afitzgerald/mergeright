require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.29"
  sha256 "15625f724554fb6a65a2ed145d8c4ba825728da337d949c270393873e2bd30dc"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/846645707",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
