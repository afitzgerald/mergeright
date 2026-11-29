require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.15"
  sha256 "a57a15a492aab4b120e9a0235b696fdb49af7d457274f47a0dcb16078046b136"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/810218507",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
