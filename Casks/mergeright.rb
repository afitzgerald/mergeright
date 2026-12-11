cask "mergeright" do
  version "0.2.7"
  sha256 "5e888e14e650be259895d793c51f1346ff681574661c8f3c4ed7d72272bccdd0"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.7/MergeRight-0.2.7-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
