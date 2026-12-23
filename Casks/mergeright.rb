cask "mergeright" do
  version "0.2.13"
  sha256 "c5d9ab5ae19755191db451aab668a5615030507bc56d91061fc6b52120f3908c"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.13/MergeRight-0.2.13-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
