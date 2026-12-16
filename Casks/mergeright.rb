cask "mergeright" do
  version "0.2.9"
  sha256 "1520a1e1e08242f15b83469cd8d7761f8dc4e6f54c191d7e18c2299f94051f24"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.9/MergeRight-0.2.9-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
