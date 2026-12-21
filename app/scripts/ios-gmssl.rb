require 'digest'
require 'fileutils'
require 'tempfile'

# Use portable C on both the device and simulator. Only the app needs SM2/3/4.
module GmSSL
  REVISION = '24ae482701a7b124826c382fffc55c19f76d475d'
  SHA256 = 'bc3ef40fd058b35b5f09534c9cd4500ca4d70dc6abe166e74f9ef22a29e108c6'
  SOURCES = %w[asn1 debug ec hex rand_apple sm2_enc sm2_exch sm2_key sm2_sign sm2_z256 sm2_z256_table
               sm3 sm3_kdf sm4 sm4_cbc x509_alg x509_cer x509_key].map { |name| "src/#{name}.c" }.freeze

  def self.prepare(root)
    archive = File.join(root, "gmssl-#{REVISION}.tar.gz")
    unless File.file?(archive) && Digest::SHA256.file(archive).hexdigest == SHA256
      Tempfile.create('gmssl', root) do |file|
        url = "https://codeload.github.com/guanzhi/GmSSL/tar.gz/#{REVISION}"
        raise '无法下载 GmSSL' unless system('curl', '-fsSL', '--retry', '2', '--max-time', '90', '-o', file.path, url)
        raise 'GmSSL 源码校验失败' unless Digest::SHA256.file(file.path).hexdigest == SHA256
        FileUtils.mv(file.path, archive)
      end
    end
    dest = File.join(root, 'GmSSL')
    FileUtils.mkdir_p(dest)
    files = (SOURCES + %w[include LICENSE]).map { |name| "GmSSL-#{REVISION}/#{name}" }
    raise '无法解压 GmSSL' unless system('tar', '-xzf', archive, '-C', dest, '--strip-components=1', *files)
    FileUtils.cp(File.join(dest, 'LICENSE'), File.join(dest, 'GmSSL-LICENSE.txt'))
  end
end
