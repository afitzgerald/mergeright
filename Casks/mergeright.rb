cask "mergeright" do
  version "0.2.4"
  sha256 "994f46da47906884b25c498a5b6289cf9e420dcb9fd842d7b8c3892cb5aba88e"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.4/MergeRight-0.2.4-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
