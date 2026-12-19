Pod::Spec.new do |s|
  s.name           = 'OctopSemanticEmbedding'
  s.version        = '1.0.0'
  s.summary        = 'On-device semantic embeddings for OctopBot main-chat routing'
  s.description    = 'Mean-pooled NLContextualEmbedding vectors; no model ships in the app.'
  s.license        = 'MIT'
  s.author         = 'OctopBot'
  s.homepage       = 'https://github.com/TencentCloud/Octop'
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'NaturalLanguage'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
