require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.23"
  sha256 "a26f45d745273830ab063b7575cbd285f7183be18199e0248cc3f27235afd7db"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/835116119",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
