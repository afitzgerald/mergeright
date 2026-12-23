cask "mergeright" do
  version "0.2.12"
  sha256 "1fde44b44106591bf1557c831d5a5775f596cbaafa9bed7b672d19fac74b7f4c"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.12/MergeRight-0.2.12-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
