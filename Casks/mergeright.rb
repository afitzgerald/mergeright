cask "mergeright" do
  version "0.2.5"
  sha256 "1c24a159233f98f72e431bbf3bc29ebb6826131e339644ac3a79346d5ad51f5b"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.5/MergeRight-0.2.5-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
