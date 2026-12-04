require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.21"
  sha256 "dfa02677b560f237196cc4abe4c96865f8108927fa82202dc7824b19ac75b701"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/829691868",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
