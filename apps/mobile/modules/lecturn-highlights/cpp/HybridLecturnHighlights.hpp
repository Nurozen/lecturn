#pragma once

#include "HybridLecturnHighlightsSpec.hpp"

namespace margelo::nitro::lecturnhighlights {

class HybridLecturnHighlights : public HybridLecturnHighlightsSpec {
public:
  HybridLecturnHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::lecturnhighlights
