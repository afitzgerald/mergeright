cask "mergeright" do
  version "0.2.6"
  sha256 "88d2085f3cf67a2a3952293a6a3a6c3d614ab26d77919227adcfd57f9fe06d47"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.6/MergeRight-0.2.6-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
