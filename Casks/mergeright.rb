cask "mergeright" do
  version "0.2.19"
  sha256 "c2a04da4258a7c5160d96ab23497f5943c6a8f12550768ba5519c155ef325ed7"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.19/MergeRight-0.2.19-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
