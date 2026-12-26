cask "mergeright" do
  version "0.2.16"
  sha256 "39fa93e20241c0263314452bd741186bf8e9ea60f235b75461ab1b1b516fb2a0"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.16/MergeRight-0.2.16-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
