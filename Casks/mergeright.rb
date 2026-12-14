cask "mergeright" do
  version "0.2.8"
  sha256 "8dd63530ea1218a9471c39cc9860425a260de82517235e7e9e22618ebaabd613"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.8/MergeRight-0.2.8-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
