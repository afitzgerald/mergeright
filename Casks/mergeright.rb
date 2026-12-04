require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.22"
  sha256 "5d1c3d70d19fc28a3f260e50a85b505371b57a41fbfb7173dcfca8cf39e4ab98"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/832712753",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
