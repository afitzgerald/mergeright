require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.20"
  sha256 "4ee59c23686636b20ab96739ef47d7e0ea84bfd7ce28c593fe143251c83f525c"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/823505138",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
