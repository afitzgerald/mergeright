cask "mergeright" do
  version "0.2.18"
  sha256 "96308e82c0f01af76395131c92d0fb1baaa9f13fd89e467ae1a0586c42da960c"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.18/MergeRight-0.2.18-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
