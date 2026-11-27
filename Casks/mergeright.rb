require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.11"
  sha256 "196b6b01f7a5e02045dd28d51ae300ed510fc831311928f02f8e4499051077b2"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/802166141",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
