cask "mergeright" do
  version "0.2.10"
  sha256 "0206c60f56ade7637f425abb5f75221888c2a8bee0f33ba540cada63abe32e8b"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.10/MergeRight-0.2.10-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
