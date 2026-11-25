require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.1"
  sha256 "a97b384c6fccd34e0e98eed4c75a36fe5d27cb244a34d802bfc96406aa853d43"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/791965237",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
