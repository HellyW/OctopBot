import ExpoModulesCore
import Foundation
import NaturalLanguage

/**
 * On-device semantic embeddings for main-chat routing recall.
 *
 * Uses the system NLContextualEmbedding model (iOS 17+): nothing ships in
 * the app bundle, the OS manages the model assets, and no text leaves the
 * phone. Each text becomes one mean-pooled, unit-normalized vector.
 * Everything is best-effort — missing assets, an unsupported language, or
 * any framework error returns an empty result and the JS side falls back
 * to keyword routing plus the classifier, exactly as before.
 *
 * The result crosses the bridge as a JSON string ("[[0.1,…],…]") so the
 * shape stays explicit regardless of bridge array conversion details.
 */
public class OctopSemanticEmbeddingModule: Module {
  private let queue = DispatchQueue(label: "octop.semantic-embedding", qos: .userInitiated)
  private var models: [String: NLContextualEmbedding] = [:]
  private var loaded: Set<String> = []

  public func definition() -> ModuleDefinition {
    Name("OctopSemanticEmbedding")

    AsyncFunction("embed") { (texts: [String], language: String) -> String in
      return self.embed(texts: texts, language: language)
    }
  }

  private func embed(texts: [String], language: String) -> String {
    return queue.sync {
      guard #available(iOS 17.0, *) else { return "" }
      let nlLanguage: NLLanguage = language == "zh" ? .simplifiedChinese : .english
      let model: NLContextualEmbedding
      if let cached = models[language] {
        model = cached
      } else if let created = NLContextualEmbedding(language: nlLanguage) {
        models[language] = created
        model = created
      } else {
        return ""
      }
      guard model.hasAvailableAssets else {
        // One-time system asset download, kicked off in the background;
        // until it lands the caller routes without semantic recall.
        model.requestAssets { _, _ in }
        return ""
      }
      if !loaded.contains(language) {
        do {
          try model.load()
          loaded.insert(language)
        } catch {
          return ""
        }
      }
      var vectors: [[Double]] = []
      vectors.reserveCapacity(texts.count)
      for text in texts {
        let trimmed = String(text.prefix(512))
        guard !trimmed.isEmpty,
              let result = try? model.embeddingResult(for: trimmed, language: nlLanguage)
        else {
          return ""
        }
        var sum = [Double](repeating: 0, count: model.dimension)
        var tokens = 0.0
        result.enumerateTokenVectors(in: trimmed.startIndex..<trimmed.endIndex) { vector, _ in
          guard vector.count == sum.count else { return false }
          for index in 0..<sum.count {
            sum[index] += vector[index]
          }
          tokens += 1
          return true
        }
        guard tokens > 0 else { return "" }
        var norm = 0.0
        for index in 0..<sum.count {
          sum[index] /= tokens
          norm += sum[index] * sum[index]
        }
        norm = sqrt(norm)
        guard norm > 0 else { return "" }
        vectors.append(sum.map { $0 / norm })
      }
      guard let data = try? JSONSerialization.data(withJSONObject: vectors),
            let json = String(data: data, encoding: .utf8)
      else {
        return ""
      }
      return json
    }
  }
}
