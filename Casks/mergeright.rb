require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.10"
  sha256 "35488f6a8cc498034ddf44f2eb3b98894e0760f47f616bfab50e0d9bd17cebdb"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/801840247",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
