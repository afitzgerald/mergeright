require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.9"
  sha256 "d4187a9e72825500686135d1ee62cf962c8f65e0a99744b5ebe22a80721ccac7"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/801214897",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
