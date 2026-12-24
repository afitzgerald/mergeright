cask "mergeright" do
  version "0.2.14"
  sha256 "db56e1c249b7a0f9cad16fbb871e1009941a2389d7cd6fcddb893d96e35eb987"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.14/MergeRight-0.2.14-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
