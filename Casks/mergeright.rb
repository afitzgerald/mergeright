require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.14"
  sha256 "b50f196ee557e99dbc16081edb1e2194af022c574433c67fc943920a0d91c9c7"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/805725589",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
