require "#{Tap.fetch('afitzgerald/mergeright').path}/Scripts/homebrew/macos_download"

cask "mergeright" do
  version "0.1.2"
  sha256 "b0e4202b908ca86b22c0d52a57b999983995e247103ebfae468ec67edc31e384"

  url "https://api.github.com/repos/afitzgerald/mergeright-tauri/releases/assets/794328524",
      using: MergeRightDownloadStrategy
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"
end
