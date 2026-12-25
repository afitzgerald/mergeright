cask "mergeright" do
  version "0.2.15"
  sha256 "20f1fbf148f687f8f88abfb885408a8d10249fd9266ca28440d45b7e9b980396"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.15/MergeRight-0.2.15-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
