cask "mergeright" do
  version "0.2.21"
  sha256 "8b14fb1af7c87fdab40cc437170c1d3791354a881263d5b651baaf764cf99e40"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.21/MergeRight-0.2.21-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
