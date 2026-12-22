cask "mergeright" do
  version "0.2.11"
  sha256 "69c73c88d2e73bfba6e1983dfd912f0b15baa822b0b8412f0ca39713df2480b5"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.11/MergeRight-0.2.11-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
