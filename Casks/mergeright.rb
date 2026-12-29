cask "mergeright" do
  version "0.2.20"
  sha256 "0f28238a7b924adf3cb2fae1d61d44da4fec6e632e8e25450fe86d2c0b473af1"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.20/MergeRight-0.2.20-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
