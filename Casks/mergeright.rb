require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.8"
  sha256 "d6a447d375f696727314afdbb2a445aeef72b949450ed066176a08e8ecc2c237"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/799418536",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
