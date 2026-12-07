// Generated from schema/definition.schema.json; do not edit.
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// node_modules/ajv/dist/runtime/ucs2length.js
var require_ucs2length = __commonJS({
  "node_modules/ajv/dist/runtime/ucs2length.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    function ucs2length(str) {
      const len = str.length;
      let length = 0;
      let pos = 0;
      let value;
      while (pos < len) {
        length++;
        value = str.charCodeAt(pos++);
        if (value >= 55296 && value <= 56319 && pos < len) {
          value = str.charCodeAt(pos);
          if ((value & 64512) === 56320)
            pos++;
        }
      }
      return length;
    }
    exports.default = ucs2length;
    ucs2length.code = 'require("ajv/dist/runtime/ucs2length").default';
  }
});

// node_modules/fast-deep-equal/index.js
var require_fast_deep_equal = __commonJS({
  "node_modules/fast-deep-equal/index.js"(exports, module) {
    "use strict";
    module.exports = function equal(a, b) {
      if (a === b) return true;
      if (a && b && typeof a == "object" && typeof b == "object") {
        if (a.constructor !== b.constructor) return false;
        var length, i, keys;
        if (Array.isArray(a)) {
          length = a.length;
          if (length != b.length) return false;
          for (i = length; i-- !== 0; )
            if (!equal(a[i], b[i])) return false;
          return true;
        }
        if (a.constructor === RegExp) return a.source === b.source && a.flags === b.flags;
        if (a.valueOf !== Object.prototype.valueOf) return a.valueOf() === b.valueOf();
        if (a.toString !== Object.prototype.toString) return a.toString() === b.toString();
        keys = Object.keys(a);
        length = keys.length;
        if (length !== Object.keys(b).length) return false;
        for (i = length; i-- !== 0; )
          if (!Object.prototype.hasOwnProperty.call(b, keys[i])) return false;
        for (i = length; i-- !== 0; ) {
          var key = keys[i];
          if (!equal(a[key], b[key])) return false;
        }
        return true;
      }
      return a !== a && b !== b;
    };
  }
});

// node_modules/ajv/dist/runtime/equal.js
var require_equal = __commonJS({
  "node_modules/ajv/dist/runtime/equal.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var equal = require_fast_deep_equal();
    equal.code = 'require("ajv/dist/runtime/equal").default';
    exports.default = equal;
  }
});

// schema-validator.mjs
var validate = validate20;
var schema31 = { "$schema": "https://json-schema.org/draft/2020-12/schema", "$id": "definition.schema.json", "title": "\u30EF\u30FC\u30AF\u30D5\u30ED\u30FC\u306E\u5B9A\u7FA9", "type": "object", "additionalProperties": false, "required": ["format", "id", "version", "title", "purpose", "phases", "deliverables", "acceptance"], "properties": { "format": { "enum": [1, 2], "description": "\u5B9A\u7FA9\u306E\u5F62\u306E\u7248\u30022 \u306F\u9054\u6210\u6761\u4EF6\u306E\u7A2E\u985E\uFF08kind\uFF09\u30FB\u62C5\u5F53\u306E\u5F79\u5272\uFF08performers\uFF09\u30FB\u8077\u52D9\u5206\u96E2\uFF08separations\uFF09\u3092\u4F7F\u3046\u5F62\u30022 \u3092\u77E5\u3089\u306A\u3044\u5229\u7528\u5074\u306F\u8AAD\u307F\u8FBC\u307F\u3067\u65AD\u308B\u30021 \u306E\u5B9A\u7FA9\u306B\u3053\u308C\u3089\u306E\u6B04\u306F\u66F8\u3051\u306A\u3044" }, "id": { "$ref": "#/$defs/id" }, "version": { "type": "string", "pattern": "^[0-9]+\\.[0-9]+\\.[0-9]+$" }, "title": { "type": "string", "minLength": 1 }, "purpose": { "type": "string", "minLength": 1, "description": "\u3053\u306E\u5B9A\u7FA9\u3067\u4F55\u3092\u4F5C\u308B\u304B" }, "phases": { "type": "array", "minItems": 1, "items": { "type": "object", "additionalProperties": false, "required": ["id", "name", "purpose", "after", "deliverables", "acceptance"], "properties": { "id": { "$ref": "#/$defs/id" }, "name": { "type": "string", "minLength": 1 }, "purpose": { "type": "string", "minLength": 1 }, "after": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "\u5148\u306B\u7D42\u3048\u3066\u3044\u308B\u5DE5\u7A0B" }, "deliverables": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" } }, "acceptance": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" }, "description": "\u3053\u306E\u5DE5\u7A0B\u3092\u7D42\u3048\u308B\u6761\u4EF6" }, "icon": { "type": "string", "pattern": "^[a-z][a-z0-9]*(-[a-z0-9]+)*$", "description": "\u753B\u9762\u3067\u5DE5\u7A0B\u3084\u307E\u3068\u307E\u308A\u306E\u6A2A\u306B\u51FA\u3059\u30A2\u30A4\u30B3\u30F3\u306E\u540D\u524D\uFF08\u82F1\u5C0F\u6587\u5B57\u306E\u8A9E\u3092\u30CF\u30A4\u30D5\u30F3\u3067\u3064\u306A\u3050\u3002\u4F8B lightbulb\u30FBruler\u30FBfile-text\uFF09\u3002\u4F7F\u3046\u5074\u304C\u77E5\u3089\u306A\u3044\u540D\u524D\u306A\u3089\u3001\u51FA\u3055\u305A\u306B\u540D\u524D\u3060\u3051\u3092\u898B\u305B\u3066\u3088\u3044" }, "per": { "type": "object", "additionalProperties": false, "required": ["item", "from"], "description": "\u3053\u306E\u5DE5\u7A0B\u3092\u9805\u76EE\u3054\u3068\u306B\u7E70\u308A\u8FD4\u3059\u3002from \u306E\u6210\u679C\u7269\u306B\u3042\u308B item \u306E\u7A2E\u985E\u306E\u9805\u76EE\u3054\u3068\u306B\u3001\u4F5C\u696D\u5358\u4F4D\uFF08\u4F5C\u696D\u306E\u5834\u6240\u30FB\u78BA\u304B\u3081\u30FB\u53D7\u3051\u5165\u308C\u30FB\u56FA\u5B9A\u7248\uFF09\u304C\u3067\u304D\u308B\u3002\u4E0B\u6D41\u306E\u5DE5\u7A0B\u306B\u540C\u3058 per \u304C\u3042\u308C\u3070\u5358\u4F4D\u3069\u3046\u3057\u304C\u3064\u306A\u304C\u308B", "properties": { "item": { "$ref": "#/$defs/id", "description": "\u7E70\u308A\u8FD4\u3059\u9805\u76EE\u306E\u7A2E\u985E\uFF08items \u306E id\uFF09" }, "from": { "$ref": "#/$defs/id", "description": "\u305D\u306E\u9805\u76EE\u3092\u6301\u3064\u4E0A\u6D41\u306E\u5DE5\u7A0B\u306E\u6210\u679C\u7269" } } }, "work": { "type": "string", "enum": ["host", "external"], "description": "format 2\uFF1A\u3053\u306E\u5DE5\u7A0B\u306E\u4ED5\u4E8B\u304C\u3001Host \u306E\u4E2D\u3067\u8A3C\u8DE1\u3092\u53D6\u308C\u308B\u884C\u70BA\u3060\u3051\u3067\u7D42\u308F\u308B\u304B\uFF08host\uFF09\u3001Host \u306E\u5916\u306E\u884C\u70BA\uFF08\u8A66\u884C\u306E\u5B9F\u65BD\u30FB\u73FE\u5730\u3067\u306E\u4F5C\u696D\u30FB\u5916\u90E8\u306E\u9053\u5177\u3067\u306E\u4F5C\u696D\u306A\u3069\uFF09\u3092\u542B\u3080\u304B\uFF08external\uFF09\u3002\u66F8\u304B\u306A\u3051\u308C\u3070\u672A\u5206\u985E\u3002\u8077\u52D9\u5206\u96E2 not-performer \u306E\u4F5C\u696D\u8005\u306E\u96C6\u5408\u3092 Host \u304C\u78BA\u5B9A\u3067\u304D\u308B\u304B\u306B\u4F7F\u3046\uFF08docs/approval-policy-contract.md \xA75.1\uFF09" } } } }, "sections": { "type": "array", "description": "\u5DE5\u7A0B\u306E\u307E\u3068\u307E\u308A\u306E\u65E2\u5B9A\u306E\u5206\u3051\u65B9\u3002\u3069\u306E\u5DE5\u7A0B\u3082\u3061\u3087\u3046\u3069 1 \u3064\u306E\u307E\u3068\u307E\u308A\u306B\u5165\u308A\u3001\u307E\u3068\u307E\u308A\u306E\u4E26\u3073\u3068\u4E2D\u306E\u5DE5\u7A0B\u306E\u4E26\u3073\u306F\u5DE5\u7A0B\u306E\u9806\u306B\u5F93\u3046\u3002\u4F7F\u3046\u5074\u306F\u3053\u308C\u3092\u51FA\u767A\u70B9\u306B\u5206\u3051\u65B9\u3092\u5909\u3048\u3066\u3088\u3044", "items": { "type": "object", "additionalProperties": false, "required": ["id", "name", "phases"], "properties": { "id": { "$ref": "#/$defs/id" }, "name": { "type": "string", "minLength": 1 }, "phases": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" }, "description": "\u3053\u306E\u307E\u3068\u307E\u308A\u306B\u5165\u308B\u5DE5\u7A0B\u3002\u5DE5\u7A0B\u306E\u9806\u306B\u4E26\u3079\u308B" }, "icon": { "type": "string", "pattern": "^[a-z][a-z0-9]*(-[a-z0-9]+)*$", "description": "\u753B\u9762\u3067\u5DE5\u7A0B\u3084\u307E\u3068\u307E\u308A\u306E\u6A2A\u306B\u51FA\u3059\u30A2\u30A4\u30B3\u30F3\u306E\u540D\u524D\uFF08\u82F1\u5C0F\u6587\u5B57\u306E\u8A9E\u3092\u30CF\u30A4\u30D5\u30F3\u3067\u3064\u306A\u3050\u3002\u4F8B lightbulb\u30FBruler\u30FBfile-text\uFF09\u3002\u4F7F\u3046\u5074\u304C\u77E5\u3089\u306A\u3044\u540D\u524D\u306A\u3089\u3001\u51FA\u3055\u305A\u306B\u540D\u524D\u3060\u3051\u3092\u898B\u305B\u3066\u3088\u3044" } } } }, "deliverables": { "type": "array", "items": { "type": "object", "additionalProperties": false, "required": ["id", "name", "form", "outline"], "properties": { "id": { "$ref": "#/$defs/id" }, "name": { "type": "string", "minLength": 1 }, "form": { "type": "string", "minLength": 1, "description": "\u6210\u679C\u7269\u306E\u8868\u73FE\u5F62\u614B\u3002\u8868\u793A\u7528\u306E\u5206\u985E\u3067\u3042\u308AEditor kind\u3084\u51FA\u529B\u5F62\u5F0F\u3092\u56FA\u5B9A\u3057\u306A\u3044\u3002\u7DE8\u96C6\u30FB\u51FA\u529B\u306E\u53EF\u5426\u306FEditor Platform\u306E\u516C\u958Bcapabilities\u306B\u5F93\u3046" }, "outline": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/section" }, "description": "\u898B\u51FA\u3057\u306E\u4E26\u3073\u3002\u4EBA\u304C\u78BA\u304B\u3081\u308B\u9806" }, "uses": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "\u3082\u3068\u306B\u3059\u308B\u6210\u679C\u7269" }, "view": { "$ref": "#/$defs/view" } } } }, "items": { "type": "array", "description": "ID \u3092\u6301\u3064\u9805\u76EE\u306E\u7A2E\u985E\u3002\u5F71\u97FF\u3068\u7DB2\u7F85\u306F\u3053\u306E\u8868\u3068 rules \u3060\u3051\u3067\u6C7A\u3081\u308B", "items": { "type": "object", "additionalProperties": false, "required": ["id", "name", "idForm"], "properties": { "id": { "$ref": "#/$defs/id" }, "name": { "type": "string", "minLength": 1 }, "idForm": { "type": "string", "description": "\u9805\u76EE\u306E ID \u306E\u5F62\u3002{nn}\u30FB{nnn} \u306F\u6841\u3092\u305D\u308D\u3048\u305F\u9023\u756A\u3001{n} \u306F\u9023\u756A\u3001{parent} \u306F\u89AA\u306E\u9805\u76EE\u306E ID" }, "parent": { "$ref": "#/$defs/id", "description": "\u89AA\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3002ID \u306F\u89AA\u306E ID \u304B\u3089\u4F5C\u308B" }, "work": { "type": "object", "additionalProperties": false, "minProperties": 1, "description": "\u4F5C\u696D\u5358\u4F4D\u306B\u4F7F\u3046\u6B04\u306E\u540D\u524D\uFF08\u9805\u76EE\u306E\u4E2D\u306E\u6B04\u540D\uFF09\u3002\u5024\u306F ID \u3084\u9053\u7B4B\u306E\u914D\u5217\u304B\u3001\u8AAD\u70B9\u30FB\u30B3\u30F3\u30DE\u3067\u533A\u5207\u3063\u305F\u6587\u5B57\u5217", "properties": { "needs": { "type": "string", "minLength": 1, "description": "\u7740\u624B\u306E\u524D\u306B\u53D6\u308A\u8FBC\u307F\u304C\u8981\u308B\u9805\u76EE\uFF08\u6280\u8853\u306E\u4F9D\u5B58\uFF09" }, "mergeAfter": { "type": "string", "minLength": 1, "description": "\u53D6\u308A\u8FBC\u307F\u306E\u9806\u3060\u3051\u3092\u6C7A\u3081\u308B\u9805\u76EE\uFF08\u7740\u624B\u306F\u6B62\u3081\u306A\u3044\uFF09" }, "decisions": { "type": "string", "minLength": 1, "description": "\u7740\u624B\u30FB\u516C\u958B\u306E\u524D\u306B\u8981\u308B\u4EBA\u306E\u5224\u65AD" }, "scope": { "type": "string", "minLength": 1, "description": "\u5909\u3048\u3066\u3088\u3044\u9053\u7B4B" }, "reads": { "type": "string", "minLength": 1, "description": "\u5909\u3048\u306A\u3044\u304C\u983C\u3063\u3066\u3044\u308B\u9053\u7B4B" }, "shared": { "type": "string", "minLength": 1, "description": "\u76F4\u5217\u306B\u3059\u308B\u5171\u6709\u8CC7\u6E90\u306E\u540D\u524D" }, "stream": { "type": "string", "minLength": 1, "description": "\u675F\u306D\u3066\u898B\u308B\u6D41\u308C\u306E\u540D\u524D" } } } } } }, "rules": { "type": "array", "description": "\u5F15\u7528\u3068\u7DB2\u7F85\u306E\u898F\u5247", "items": { "type": "object", "additionalProperties": false, "required": ["id", "type"], "properties": { "id": { "$ref": "#/$defs/id" }, "type": { "enum": ["cites", "covered"] }, "from": { "$ref": "#/$defs/id", "description": "cites\uFF1A\u5F15\u7528\u3059\u308B\u5074\u306E\u9805\u76EE\u306E\u7A2E\u985E" }, "to": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "cites\uFF1A\u5F15\u7528\u3067\u304D\u308B\u5148\u306E\u9805\u76EE\u306E\u7A2E\u985E" }, "min": { "type": "integer", "minimum": 0, "description": "cites\uFF1A\u5C11\u306A\u304F\u3068\u3082\u3044\u304F\u3064\u5F15\u7528\u3059\u308B\u304B\u30020 \u306A\u3089\u3001\u5F15\u3051\u308B\u304C\u5F15\u304B\u306A\u304F\u3066\u3088\u3044" }, "of": { "$ref": "#/$defs/id", "description": "covered\uFF1A\u5F15\u7528\u3055\u308C\u308B\u5074\u306E\u9805\u76EE\u306E\u7A2E\u985E" }, "by": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "covered\uFF1A\u5F15\u7528\u3059\u308B\u5074\u306E\u9805\u76EE\u306E\u7A2E\u985E" }, "exempt": { "const": true, "description": "covered\uFF1A\u7406\u7531\u3092\u66F8\u3051\u3070\u9664\u3051\u308B" } } } }, "strictCites": { "const": true, "description": "true \u306A\u3089\u3001\u5F15\u7528\u306F cites \u898F\u5247\u304C\u8A31\u3059\u7A2E\u985E\u306E\u7D44\u3060\u3051\u3002\u898F\u5247\u306B\u7121\u3044\u7D44\uFF08\u5411\u304D\u304C\u9006\u30FB\u7A2E\u985E\u304C\u9055\u3046\uFF09\u306E\u5F15\u7528\u3092\u3001\u4F7F\u3046\u5074\u306F\u9055\u53CD\u3068\u3057\u3066\u51FA\u3057\u3001\u305D\u306E\u5F15\u7528\u3092\u6301\u3064\u5DE5\u7A0B\u306E\u53D7\u3051\u5165\u308C\u3092\u6B62\u3081\u3001Editor \u306E\u5019\u88DC\u304B\u3089\u9078\u3076\u53E3\u3067\u3082\u65AD\u308B\u3002\u66F8\u304B\u306A\u3051\u308C\u3070\u3001\u898F\u5247\u306B\u7121\u3044\u7D44\u306E\u6271\u3044\u306F\u4F7F\u3046\u5074\u306B\u4EFB\u305B\u308B\uFF08\u898B\u672C\u306E\u691C\u67FB\u306F\u3001\u3069\u306E\u5B9A\u7FA9\u3067\u3082\u898F\u5247\u306B\u7121\u3044\u7D44\u3092\u843D\u3068\u3059\uFF09" }, "roles": { "type": "array", "description": "\u4EBA\u306E\u9054\u6210\u6761\u4EF6\u3092\u78BA\u304B\u3081\u308B\u5F79\u5272\u3002\u4EBA\u306E\u540D\u524D\u306F\u66F8\u304B\u305A\u3001\u3069\u306E\u4EBA\u304C\u5F79\u5272\u3092\u6301\u3064\u304B\u306F\u4F7F\u3046\u5074\u304C\u6C7A\u3081\u308B", "items": { "type": "object", "additionalProperties": false, "required": ["id", "name"], "properties": { "id": { "$ref": "#/$defs/id" }, "name": { "type": "string", "minLength": 1 }, "text": { "type": "string", "minLength": 1, "description": "\u5F79\u5272\u306E\u8AAC\u660E" } } } }, "acceptance": { "type": "array", "items": { "type": "object", "additionalProperties": false, "required": ["id", "text", "checkedBy", "target"], "properties": { "id": { "$ref": "#/$defs/id" }, "text": { "type": "string", "minLength": 1 }, "checkedBy": { "enum": ["\u4EBA", "AI"] }, "kind": { "enum": ["verification", "completion", "confirmation", "approval"], "description": "\u6761\u4EF6\u306E\u7A2E\u985E\uFF08format 2 \u3060\u3051\u3002format 2 \u3067\u306F\u5FC5\u305A\u66F8\u304F\uFF09\u3002verification \u306F AI\u30FB\u6A5F\u68B0\u306E\u691C\u8A3C\uFF08checkedBy \u306F AI\uFF09\u3002completion \u306F\u62C5\u5F53\u8005\u304C\u4ED5\u4E8B\u3092\u7D42\u3048\u305F\u8A18\u9332\u3001confirmation \u306F\u4EBA\u306E\u5185\u5BB9\u306E\u78BA\u8A8D\u3001approval \u306F\u6A29\u9650\u3092\u6301\u3064\u4EBA\u306E\u6B63\u5F0F\u627F\u8A8D\uFF08\u3069\u308C\u3082 checkedBy \u306F \u4EBA\uFF09\u3002AI \u306E\u691C\u8A3C\u306F\u4EBA\u306E\u78BA\u8A8D\u30FB\u627F\u8A8D\u306E\u4EE3\u308F\u308A\u306B\u306A\u3089\u306A\u3044" }, "target": { "$ref": "#/$defs/id", "description": "\u78BA\u304B\u3081\u308B\u6210\u679C\u7269" }, "rules": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "\u3053\u306E\u6761\u4EF6\u3092\u6A5F\u68B0\u3067\u78BA\u304B\u3081\u308B\u898F\u5247" }, "approvers": { "type": "object", "additionalProperties": false, "required": ["roles"], "description": "\u4EBA\u306E\u6761\u4EF6\u3092\u78BA\u304B\u3081\u308B\u4EBA\u306E\u6C7A\u307E\u308A\uFF08\u4EBA\u306E\u6761\u4EF6\u3060\u3051\uFF09\u3002\u3069\u308C\u304B\u306E\u5F79\u5272\u3092\u6301\u3064\u3001\u9055\u3046\u4EBA\u306E\u78BA\u304B\u3081\u304C count \u4EBA\u5206\u3042\u308C\u3070\u6E80\u305F\u3059", "properties": { "roles": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" }, "description": "\u78BA\u304B\u3081\u308B\u5F79\u5272\uFF08roles \u306E id\uFF09" }, "count": { "type": "integer", "minimum": 1, "description": "\u8981\u308B\u4EBA\u6570\uFF08\u65E2\u5B9A 1\uFF09" } } }, "performers": { "type": "object", "additionalProperties": false, "required": ["roles"], "description": "completion \u306E\u6761\u4EF6\u3060\u3051\uFF08format 2\uFF09\u3002\u3053\u306E\u4ED5\u4E8B\u306E\u62C5\u5F53\u306B\u306A\u308C\u308B\u5F79\u5272\u3002\u4EBA\u6570\u306F\u6301\u305F\u305A\u3001\u8AB0\u304C\u62C5\u5F53\u304B\u306F\u4F7F\u3046\u5074\u304C\u6C7A\u3081\u308B", "properties": { "roles": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" }, "description": "\u62C5\u5F53\u306B\u306A\u308C\u308B\u5F79\u5272\uFF08roles \u306E id\uFF09" } } } } } }, "separations": { "type": "array", "description": "\u8077\u52D9\u5206\u96E2\uFF08format 2 \u3060\u3051\uFF09\u3002\u4EBA\u6570\uFF08approvers.count\uFF09\u3068\u306F\u5225\u306B\u3001\u6761\u4EF6\u3092\u6E80\u305F\u3059\u81EA\u7136\u4EBA\u3069\u3046\u3057\u306E\u5206\u96E2\u3092\u5BA3\u8A00\u3059\u308B\u3002\u5F79\u5272\u540D\u30FB\u30A2\u30AB\u30A6\u30F3\u30C8\u304C\u9055\u3046\u3060\u3051\u3067\u306F\u5225\u4EBA\u3068\u3057\u306A\u3044\u3002AI\u30FB\u30B5\u30FC\u30D3\u30B9\u30A2\u30AB\u30A6\u30F3\u30C8\u306F\u6570\u3048\u306A\u3044", "items": { "type": "object", "additionalProperties": false, "required": ["id", "type", "conditions", "applies"], "properties": { "id": { "$ref": "#/$defs/id" }, "type": { "enum": ["distinct-persons", "not-performer"], "description": "distinct-persons\uFF1A\u6319\u3052\u305F\u6761\u4EF6\u3092\u6E80\u305F\u3059\u305F\u3081\u306B\u6570\u3048\u308B\u4EBA\u304C\u3001\u6761\u4EF6\u3092\u307E\u305F\u3044\u3067\u4E92\u3044\u306B\u5225\u306E\u81EA\u7136\u4EBA\u3002not-performer\uFF1A\u6319\u3052\u305F\u6761\u4EF6\u3092\u6E80\u305F\u3059\u305F\u3081\u306B\u6570\u3048\u308B\u4EBA\u304C\u3001\u5BFE\u8C61\u7248\u306E\u4F5C\u696D\u8005\u306E\u96C6\u5408\uFF08\u4F5C\u6210\u30FB\u5909\u66F4\u3057\u305F\u4EBA\u3014AI \u306B\u983C\u3093\u3060\u4EBA\u3092\u542B\u3080\u3015\u30FB\u5B9F\u65BD\u3057\u305F\u4EBA\u30FBcompletion \u3092\u8A18\u9332\u3057\u305F\u4EBA\uFF09\u306B\u5165\u3089\u306A\u3044\u3002\u4F5C\u696D\u8005\u306E\u96C6\u5408\u306F\u4F7F\u3046\u5074\u304C\u5BFE\u8C61\u7248\u3054\u3068\u306B\u56FA\u5B9A\u3057\u3001\u78BA\u5B9A\u3067\u304D\u306A\u3051\u308C\u3070\u72EC\u7ACB\u6027\u672A\u78BA\u8A8D\u3068\u3057\u3066\u4FDD\u7559\u3059\u308B" }, "conditions": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" }, "description": "\u5BFE\u8C61\u306E\u9054\u6210\u6761\u4EF6\uFF08confirmation \u304B approval\uFF09" }, "applies": { "enum": ["always", "when-policy"], "description": "always\uFF1A\u4ED5\u4E8B\u306E\u6027\u8CEA\u304C\u5206\u96E2\u3092\u6C42\u3081\u308B\u3002\u3069\u306E\u65B9\u91DD\u3067\u3082\u52B9\u304D\u3001\u4E00\u4EBA\u3067\u306F\u6E80\u305F\u305B\u306A\u3044\u3002when-policy\uFF1A\u9069\u7528\u65B9\u91DD\u304C\u6709\u52B9\u306B\u3057\u305F\u3068\u304D\u3060\u3051\u52B9\u304F" }, "text": { "type": "string", "minLength": 1, "description": "\u5206\u96E2\u306E\u8AAC\u660E" } } } }, "gates": { "type": "array", "description": "\u65E2\u5B9A\u306E\u30B2\u30FC\u30C8\u3002\u5DE5\u7A0B\u306E\u4F5C\u696D\u306E\u3042\u3068\u306B\u5229\u7528\u5074\u306E\u9053\u5177\u304C\u6D41\u3059\u691C\u67FB\u306E\u30B3\u30DE\u30F3\u30C9\u3002Project \u3092\u59CB\u3081\u308B\u3068\u304D\u306B\u5229\u7528\u5074\u306E\u8A2D\u5B9A\u3078\u5199\u3057\u3001\u5229\u7528\u5074\u304C\u81EA\u5206\u306E\u9053\u5177\u306B\u5408\u308F\u305B\u3066\u5909\u3048\u3066\u3088\u3044", "items": { "$ref": "#/$defs/gate" } }, "placements": { "type": "array", "minItems": 1, "description": "\u7F6E\u304D\u5834\u6240\u306E\u5F62\uFF08\u4EFB\u610F\uFF09\u3002\u540C\u3058\u5DE5\u7A0B\u306E\u307E\u307E\u3001\u4F5C\u308B\u3082\u306E\u3092\u7F6E\u304F\u30EA\u30DD\u30B8\u30C8\u30EA\u306E\u5F62\u3054\u3068\u306B\u3001\u65E2\u5B9A\u306E\u30B2\u30FC\u30C8\u3068\u6210\u679C\u7269\u306E\u7F6E\u304D\u5834\u6240\u3092\u5909\u3048\u308B\u3002\u5229\u7528\u5074\u306F Project \u3092\u59CB\u3081\u308B\u3068\u304D\u306B 1 \u3064\u9078\u3076\uFF08\u6700\u521D\u306E\u3082\u306E\u304C\u65E2\u5B9A\uFF09\u3002\u9078\u3093\u3060\u5F62\u306E gates \u306F\u5B9A\u7FA9\u306E gates \u306E\u4EE3\u308F\u308A\u306B\u5199\u3057\u3001paths \u306F\u6210\u679C\u7269\u306E\u7F6E\u304D\u5834\u6240\u3092\u5909\u3048\u308B", "items": { "$ref": "#/$defs/placement" } } }, "$defs": { "id": { "type": "string", "pattern": "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, "section": { "type": "object", "additionalProperties": false, "required": ["heading", "describe"], "properties": { "heading": { "type": "string", "minLength": 1 }, "describe": { "type": "string", "minLength": 1, "description": "\u3053\u306E\u898B\u51FA\u3057\u306E\u4E0B\u306B\u66F8\u304F\u3053\u3068" }, "repeat": { "const": true, "description": "\u9805\u76EE\u3054\u3068\u306B\u7E70\u308A\u8FD4\u3059\u898B\u51FA\u3057\uFF08\u30B9\u30C8\u30FC\u30EA\u30FC\u3054\u3068\u30FB\u753B\u9762\u3054\u3068\u306A\u3069\uFF09\u3002\u898B\u51FA\u3057\u306E\u6587\u5B57\u306F\u9805\u76EE\u306E\u540D\u524D\u306B\u7F6E\u304D\u63DB\u3048\u308B" }, "children": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/section" } }, "item": { "$ref": "#/$defs/id", "description": "\u3053\u306E\u898B\u51FA\u3057\u306E\u4E0B\u306E\u4E00\u3064\u4E00\u3064\u304C\u3001\u3053\u306E\u7A2E\u985E\u306E\u9805\u76EE\u306B\u306A\u308B" } } }, "view": { "description": "\u6210\u679C\u7269\u306E\u898B\u305B\u65B9\uFF08\u4EFB\u610F\uFF09\u3002\u56F3\u30FB\u30AB\u30F3\u30D0\u30F3\u30FB\u30BF\u30A4\u30E0\u30E9\u30A4\u30F3\u30FB\u30AB\u30EC\u30F3\u30C0\u30FC\u30FB\u8868\u30FB\u30D5\u30A9\u30FC\u30E0\u30FB\u30DE\u30C8\u30EA\u30AF\u30B9\u30FB\u30DE\u30A4\u30F3\u30C9\u30DE\u30C3\u30D7\u3092 1 \u3064\u304B\u3001\u914D\u5217\u3067\u5E7E\u3064\u3067\u3082\uFF08as \u3054\u3068\u306B 1 \u3064\u307E\u3067\uFF09\u3002\u9053\u5177\u306F\u898B\u305B\u65B9\u3054\u3068\u306B\u898B\u3048\u65B9\u3092\u51FA\u3057\u3001\u6700\u521D\u306E\u898B\u305B\u65B9\u3067\u958B\u304F\u3002\u6C7A\u3081\u306A\u3044\u6210\u679C\u7269\u306F\u3001\u9053\u5177\u304C\u4E2D\u8EAB\u306E\u5F62\u304B\u3089\u958B\u304D\u65B9\u3092\u6C7A\u3081\u308B", "oneOf": [{ "$ref": "#/$defs/oneView" }, { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/oneView" } }] }, "graphView": { "type": "object", "additionalProperties": false, "required": ["as", "nodes"], "description": "\u56F3\uFF08as: graph\uFF09\u3002\u6210\u679C\u7269\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3054\u3068\u306B\u3001\u70B9\u30FB\u7DDA\u30FB\u67A0\u306E\u3069\u308C\u3067\u63CF\u304F\u304B\u3092\u6C7A\u3081\u308B\u3002\u9805\u76EE\u306E\u6B04 in \u306F\u5165\u308B\u67A0\u306E ID\u3001at \u306F\u70B9\u306E\u5834\u6240 [x, y]\u3001frame \u306F\u67A0\u306E\u5834\u6240\u3068\u5927\u304D\u3055 [x, y, \u5E45, \u9AD8\u3055]\uFF08\u3069\u308C\u3082\u5165\u3063\u3066\u3044\u308B\u67A0\u306E\u5DE6\u4E0A\u304B\u3089\u3002\u7121\u3051\u308C\u3070\u9053\u5177\u304C\u4E26\u3079\u308B\uFF09", "properties": { "as": { "const": "graph" }, "nodes": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/id" }, "description": "\u70B9\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "edges": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "\u7DDA\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E\u3002\u9805\u76EE\u306F from\u30FBto \u306B\u70B9\u306E ID \u3092\u6301\u3064" }, "sections": { "type": "array", "items": { "$ref": "#/$defs/id" }, "description": "\u67A0\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E\u3002\u67A0\u306E\u4E2D\u306E\u67A0\u306F in \u306B\u5916\u306E\u67A0\u306E ID" }, "colorBy": { "type": "string", "minLength": 1, "description": "\u70B9\u3068\u67A0\u306E\u8272\u3092\u5206\u3051\u308B\u6B04\u3002\u5024\u3054\u3068\u306B\u8272\u3092\u5909\u3048\u308B\uFF08\u67A0\u306F\u3001\u81EA\u5206\u306E ID \u304C\u305D\u306E\u5024\u306E\u3068\u304D\u3082\u305D\u306E\u8272\uFF09" }, "colors": { "type": "object", "additionalProperties": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" }, "description": "colorBy \u306E\u5024 \u2192 \u8272\u3002\u7121\u3044\u5024\u306F\u9053\u5177\u304C\u9078\u3076" }, "edgeColorBy": { "type": "string", "minLength": 1, "description": "\u7DDA\u306E\u8272\u3092\u5206\u3051\u308B\u6B04" }, "edgeColors": { "type": "object", "additionalProperties": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" }, "description": "edgeColorBy \u306E\u5024 \u2192 \u8272\u3002\u7121\u3044\u5024\u306F\u9053\u5177\u304C\u9078\u3076" } } }, "kanbanView": { "type": "object", "additionalProperties": false, "required": ["as", "items", "groupBy"], "description": "\u30AB\u30F3\u30D0\u30F3\uFF08as: kanban\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u3001\u6B04 groupBy \u306E\u5024\u3054\u3068\u306E\u5217\u306B\u30AB\u30FC\u30C9\u3067\u4E26\u3079\u308B\u3002\u30AB\u30FC\u30C9\u3092\u5225\u306E\u5217\u306B\u52D5\u304B\u3059\u3068\u3001\u305D\u306E\u6B04\u306E\u5024\u304C\u5909\u308F\u308B", "properties": { "as": { "const": "kanban" }, "items": { "$ref": "#/$defs/id", "description": "\u30AB\u30FC\u30C9\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "groupBy": { "type": "string", "minLength": 1, "description": "\u5217\u3092\u5206\u3051\u308B\u6B04" }, "columns": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "\u5217\u306E\u4E26\u3073\uFF08\u5024\uFF09\u3002\u66F8\u304B\u306A\u3044\u5024\u306E\u5217\u306F\u3001\u305D\u306E\u3042\u3068\u306B\u51FA\u308B" }, "card": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "\u30AB\u30FC\u30C9\u306B\u51FA\u3059\u6B04\u3002\u66F8\u304B\u306A\u3051\u308C\u3070\u9053\u5177\u304C\u9078\u3076" } } }, "timelineView": { "type": "object", "additionalProperties": false, "required": ["as", "items", "start", "end"], "description": "\u30BF\u30A4\u30E0\u30E9\u30A4\u30F3\uFF08as: timeline\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u3001\u6B04 start \u304B\u3089\u6B04 end \u307E\u3067\u306E\u5E2F\u3067\u65E5\u4ED8\u306E\u8EF8\u306B\u4E26\u3079\u308B\uFF08\u65E5\u4ED8\u306F YYYY-MM-DD\uFF09", "properties": { "as": { "const": "timeline" }, "items": { "$ref": "#/$defs/id", "description": "\u5E2F\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "start": { "type": "string", "minLength": 1, "description": "\u59CB\u307E\u308A\u306E\u65E5\u4ED8\u306E\u6B04" }, "end": { "type": "string", "minLength": 1, "description": "\u7D42\u308F\u308A\u306E\u65E5\u4ED8\u306E\u6B04" }, "groupBy": { "type": "string", "minLength": 1, "description": "\u5E2F\u306E\u884C\u3092\u5206\u3051\u308B\u6B04" }, "scale": { "enum": ["day", "week", "month"], "description": "\u8EF8\u306E\u76EE\u76DB\u308A" } } }, "calendarView": { "type": "object", "additionalProperties": false, "required": ["as", "items", "date"], "description": "\u30AB\u30EC\u30F3\u30C0\u30FC\uFF08as: calendar\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u3001\u6B04 date \u306E\u65E5\uFF08end \u304C\u3042\u308C\u3070 date \u304B\u3089 end \u307E\u3067\uFF09\u306B\u6708\u306E\u66A6\u3067\u4E26\u3079\u308B\uFF08\u65E5\u4ED8\u306F YYYY-MM-DD\uFF09\u3002\u671F\u9650\u306E\u3088\u3046\u306B\u65E5\u4ED8\u304C 1 \u3064\u306E\u9805\u76EE\u306B\u5411\u304F", "properties": { "as": { "const": "calendar" }, "items": { "$ref": "#/$defs/id", "description": "\u66A6\u306B\u7F6E\u304F\u9805\u76EE\u306E\u7A2E\u985E" }, "date": { "type": "string", "minLength": 1, "description": "\u65E5\u4ED8\u306E\u6B04\uFF08\u59CB\u307E\u308A\u306E\u65E5\uFF09" }, "end": { "type": "string", "minLength": 1, "description": "\u7D42\u308F\u308A\u306E\u65E5\u4ED8\u306E\u6B04\u3002\u7121\u3051\u308C\u3070 date \u306E\u65E5\u3060\u3051" } } }, "tableView": { "type": "object", "additionalProperties": false, "required": ["as", "items"], "description": "\u8868\uFF08as: table\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u8868\u3067\u958B\u304F\u3068\u304D\u306E\u3001\u6B04\u306E\u4E26\u3073\u30FB\u4E26\u3079\u66FF\u3048\u30FB\u307E\u3068\u3081\u65B9\u30FB\u96A0\u3059\u6B04\u3092\u6C7A\u3081\u308B\u3002\u6C7A\u3081\u306A\u3051\u308C\u3070\u9053\u5177\u304C\u6C7A\u3081\u308B", "properties": { "as": { "const": "table" }, "items": { "$ref": "#/$defs/id", "description": "\u8868\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "columns": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "\u6B04\u306E\u4E26\u3073\u3002\u66F8\u304B\u306A\u3044\u6B04\u306F\u3001\u305D\u306E\u3042\u3068\u306B\u51FA\u308B" }, "sort": { "type": "array", "items": { "type": "object", "additionalProperties": false, "required": ["by"], "properties": { "by": { "type": "string", "minLength": 1, "description": "\u4E26\u3079\u66FF\u3048\u308B\u6B04" }, "desc": { "type": "boolean", "description": "\u5927\u304D\u3044\u9806\uFF08\u65B0\u3057\u3044\u9806\uFF09\u3002\u7121\u3051\u308C\u3070\u5C0F\u3055\u3044\u9806" } } }, "description": "\u4E26\u3079\u66FF\u3048\u3002\u524D\u306E\u3082\u306E\u307B\u3069\u5148\u306B\u52B9\u304F" }, "groupBy": { "type": "string", "minLength": 1, "description": "\u884C\u3092\u307E\u3068\u3081\u308B\u6B04" }, "hide": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "\u96A0\u3059\u6B04" } } }, "formView": { "type": "object", "additionalProperties": false, "required": ["as", "items"], "description": "\u30D5\u30A9\u30FC\u30E0\uFF08as: form\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u30011 \u4EF6\u305A\u3064\u306E\u5165\u529B\u306E\u753B\u9762\u3067\u958B\u304F\u3002\u6B04\u306E\u591A\u3044\u53F0\u5E33\u306B\u5411\u304F", "properties": { "as": { "const": "form" }, "items": { "$ref": "#/$defs/id", "description": "1 \u4EF6\u305A\u3064\u958B\u304F\u9805\u76EE\u306E\u7A2E\u985E" }, "fields": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "\u6B04\u306E\u4E26\u3073\u3002\u66F8\u304B\u306A\u3044\u6B04\u306F\u3001\u305D\u306E\u3042\u3068\u306B\u51FA\u308B" } } }, "matrixView": { "type": "object", "additionalProperties": false, "required": ["as", "rows", "columns"], "description": "\u30DE\u30C8\u30EA\u30AF\u30B9\uFF08as: matrix\uFF09\u3002\u884C\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3068\u5217\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u4E26\u3079\u3001\u5F15\u7528\u306E\u8868\u306B\u3042\u308B\u7D44\u306E\u307E\u3059\u76EE\u306B\u5370\u3092\u4ED8\u3051\u308B\u3002\u307E\u3059\u76EE\u3092\u5207\u308A\u66FF\u3048\u308B\u3068\u3001\u5F15\u7528\u306E\u8868\u306E\u7D44\u304C\u5897\u3048\u308B\u30FB\u6E1B\u308B\u3002\u884C\u3068\u5217\u306E\u7A2E\u985E\u306E\u9593\u306B\u306F\u3001\u3069\u3061\u3089\u5411\u304D\u304B\u306E\u5F15\u7528\u306E\u898F\u5247\uFF08cites\uFF09\u304C\u8981\u308B", "properties": { "as": { "const": "matrix" }, "rows": { "$ref": "#/$defs/id", "description": "\u884C\u306E\u9805\u76EE\u306E\u7A2E\u985E\uFF08\u3053\u306E\u6210\u679C\u7269\u306E\u9805\u76EE\uFF09" }, "columns": { "$ref": "#/$defs/id", "description": "\u5217\u306E\u9805\u76EE\u306E\u7A2E\u985E\uFF08\u5B9A\u7FA9\u306E\u3069\u306E\u9805\u76EE\u3067\u3082\u3088\u3044\uFF09" } } }, "mindmapView": { "type": "object", "additionalProperties": false, "required": ["as", "items", "parent"], "description": "\u30DE\u30A4\u30F3\u30C9\u30DE\u30C3\u30D7\uFF08as: mindmap\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u3001\u6B04 parent \u306B\u66F8\u3044\u305F\u89AA\u306E\u9805\u76EE\u306E ID \u3067\u3064\u306A\u3044\u3060\u6728\u306B\u3057\u3066\u3001\u4E2D\u5FC3\u304B\u3089\u679D\u3067\u5E83\u3052\u308B\u3002\u70B9\u306E\u8B58\u5225\u306F\u9805\u76EE\u306E ID\u3002\u89AA\u306E\u7121\u3044\u9805\u76EE\u304C\u4E2D\u5FC3\u306E\u3059\u3050\u5916\u306E\u679D\u306B\u306A\u308B\u3002\u679D\u3092\u5225\u306E\u89AA\u3078\u52D5\u304B\u3059\u3068\u3001\u305D\u306E\u6B04\u306E\u5024\u3060\u3051\u304C\u5909\u308F\u308A\u3001\u9805\u76EE\u306E ID \u306F\u5909\u308F\u3089\u306A\u3044\u3002\u89AA\u5B50\u306F\u5F15\u7528\u3067\u306F\u306A\u304F\u3001\u679D\u306E\u5834\u6240\u3084\u4E26\u3073\u306F\u5DE5\u7A0B\u306E\u9806\u3084\u4F9D\u5B58\u3067\u306F\u306A\u3044", "properties": { "as": { "const": "mindmap" }, "items": { "$ref": "#/$defs/id", "description": "\u679D\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "parent": { "type": "string", "minLength": 1, "description": "\u89AA\u306E\u9805\u76EE\u306E ID \u3092\u6301\u3064\u6B04\u3002\u89AA\u306F\u540C\u3058\u7A2E\u985E\u306E\u5B9F\u5728\u3059\u308B\u9805\u76EE\u3067\u3001\u81EA\u5206\u3084\u5B50\u5B6B\u306F\u89AA\u306B\u3067\u304D\u306A\u3044\u3002\u7121\u3051\u308C\u3070\u6839\u306E\u679D\u3002id\u30FBname\u30FBversion\u30FBcites \u3068 colorBy \u306E\u6B04\u306F\u4F7F\u3048\u306A\u3044" }, "layout": { "enum": ["radial", "right", "tree"], "description": "\u679D\u306E\u5E83\u3052\u65B9\u3002radial \u306F\u4E2D\u5FC3\u304B\u3089\u56DB\u65B9\u3001right \u306F\u53F3\u3078\u3001tree \u306F\u4E0A\u304B\u3089\u4E0B\u3078\u3002\u66F8\u304B\u306A\u3051\u308C\u3070\u9053\u5177\u304C\u9078\u3076\u3002\u898B\u3048\u65B9\u3060\u3051\u3067\u3001\u9805\u76EE\u306E\u4E2D\u8EAB\u3084\u95A2\u4FC2\u306F\u5909\u3048\u306A\u3044" }, "colorBy": { "type": "string", "minLength": 1, "description": "\u679D\u306E\u8272\u3092\u5206\u3051\u308B\u6B04" }, "colors": { "type": "object", "additionalProperties": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" }, "description": "colorBy \u306E\u5024 \u2192 \u8272\u3002\u7121\u3044\u5024\u306F\u9053\u5177\u304C\u9078\u3076" } } }, "oneView": { "oneOf": [{ "$ref": "#/$defs/graphView" }, { "$ref": "#/$defs/kanbanView" }, { "$ref": "#/$defs/timelineView" }, { "$ref": "#/$defs/calendarView" }, { "$ref": "#/$defs/tableView" }, { "$ref": "#/$defs/formView" }, { "$ref": "#/$defs/matrixView" }, { "$ref": "#/$defs/mindmapView" }] }, "gate": { "type": "object", "additionalProperties": false, "required": ["name", "run"], "properties": { "name": { "type": "string", "minLength": 1, "description": "\u30B2\u30FC\u30C8\u306E\u540D\u524D\uFF08\u7D50\u679C\u306B\u51FA\u308B\uFF09" }, "run": { "type": "string", "minLength": 1, "description": "\u6D41\u3059\u30B3\u30DE\u30F3\u30C9\uFF08\u4F5C\u696D\u306E\u5834\u6240\u3067 shell \u304C\u6D41\u3059\uFF09" }, "limitSeconds": { "type": "number", "exclusiveMinimum": 0, "description": "\u5236\u9650\u6642\u9593\uFF08\u79D2\uFF09" }, "phases": { "type": "array", "minItems": 1, "uniqueItems": true, "items": { "$ref": "#/$defs/id" }, "description": "\u6D41\u3059\u5DE5\u7A0B\u3002\u7121\u3051\u308C\u3070\u3069\u306E\u5DE5\u7A0B\u3067\u3082\u6D41\u3059" } } }, "placement": { "type": "object", "additionalProperties": false, "required": ["id", "name"], "properties": { "id": { "$ref": "#/$defs/id" }, "name": { "type": "string", "minLength": 1 }, "text": { "type": "string", "minLength": 1, "description": "\u3069\u3093\u306A\u3068\u304D\u306B\u9078\u3076\u304B" }, "gates": { "type": "array", "items": { "$ref": "#/$defs/gate" }, "description": "\u3053\u306E\u5F62\u306E\u65E2\u5B9A\u306E\u30B2\u30FC\u30C8\u3002\u66F8\u3051\u3070\u5B9A\u7FA9\u306E gates \u306E\u4EE3\u308F\u308A\u306B\u5199\u3059\u3002\u66F8\u304B\u306A\u3051\u308C\u3070\u5B9A\u7FA9\u306E gates" }, "paths": { "type": "object", "additionalProperties": { "type": "string", "minLength": 1, "pattern": "^(?!/)(?![\\s\\S]*\\.\\.)[^\\\\\\r\\n\\u2028\\u2029]+$" }, "description": "\u6210\u679C\u7269\u306E ID \u2192 \u7F6E\u304D\u5834\u6240\uFF08\u30EA\u30DD\u30B8\u30C8\u30EA\u306E\u4E2D\u306E\u76F8\u5BFE\u306E path\u3002.. \u3068 \\ \u3068\u6539\u884C\u3092\u542B\u307E\u306A\u3044\u3002/ \u3067\u7D42\u308F\u308C\u3070\u5834\u6240\u306E\u4E0B\u306E\u30D5\u30A1\u30A4\u30EB\u5168\u90E8\uFF09\u3002\u66F8\u304B\u306A\u3044\u6210\u679C\u7269\u306F\u5229\u7528\u5074\u306E\u65E2\u5B9A\u306E\u7F6E\u304D\u5834\u6240" } } } } };
var func1 = Object.prototype.hasOwnProperty;
var func2 = require_ucs2length().default;
var pattern4 = new RegExp("^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$", "u");
var pattern5 = new RegExp("^[0-9]+\\.[0-9]+\\.[0-9]+$", "u");
var pattern10 = new RegExp("^[a-z][a-z0-9]*(-[a-z0-9]+)*$", "u");
var wrapper0 = { validate: validate21 };
function validate21(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate21.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.heading === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "heading" }, message: "must have required property 'heading'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.describe === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "describe" }, message: "must have required property 'describe'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "heading" || key0 === "describe" || key0 === "repeat" || key0 === "children" || key0 === "item")) {
        const err2 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err2];
        } else {
          vErrors.push(err2);
        }
        errors++;
      }
    }
    if (data.heading !== void 0) {
      let data0 = data.heading;
      if (typeof data0 === "string") {
        if (func2(data0) < 1) {
          const err3 = { instancePath: instancePath + "/heading", schemaPath: "#/properties/heading/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err3];
          } else {
            vErrors.push(err3);
          }
          errors++;
        }
      } else {
        const err4 = { instancePath: instancePath + "/heading", schemaPath: "#/properties/heading/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.describe !== void 0) {
      let data1 = data.describe;
      if (typeof data1 === "string") {
        if (func2(data1) < 1) {
          const err5 = { instancePath: instancePath + "/describe", schemaPath: "#/properties/describe/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/describe", schemaPath: "#/properties/describe/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.repeat !== void 0) {
      if (true !== data.repeat) {
        const err7 = { instancePath: instancePath + "/repeat", schemaPath: "#/properties/repeat/const", keyword: "const", params: { allowedValue: true }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err7];
        } else {
          vErrors.push(err7);
        }
        errors++;
      }
    }
    if (data.children !== void 0) {
      let data3 = data.children;
      if (Array.isArray(data3)) {
        if (data3.length < 1) {
          const err8 = { instancePath: instancePath + "/children", schemaPath: "#/properties/children/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
          if (vErrors === null) {
            vErrors = [err8];
          } else {
            vErrors.push(err8);
          }
          errors++;
        }
        const len0 = data3.length;
        for (let i0 = 0; i0 < len0; i0++) {
          if (!wrapper0.validate(data3[i0], { instancePath: instancePath + "/children/" + i0, parentData: data3, parentDataProperty: i0, rootData, dynamicAnchors })) {
            vErrors = vErrors === null ? wrapper0.validate.errors : vErrors.concat(wrapper0.validate.errors);
            errors = vErrors.length;
          }
        }
      } else {
        const err9 = { instancePath: instancePath + "/children", schemaPath: "#/properties/children/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err9];
        } else {
          vErrors.push(err9);
        }
        errors++;
      }
    }
    if (data.item !== void 0) {
      let data5 = data.item;
      if (typeof data5 === "string") {
        if (!pattern4.test(data5)) {
          const err10 = { instancePath: instancePath + "/item", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err10];
          } else {
            vErrors.push(err10);
          }
          errors++;
        }
      } else {
        const err11 = { instancePath: instancePath + "/item", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err11];
        } else {
          vErrors.push(err11);
        }
        errors++;
      }
    }
  } else {
    const err12 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err12];
    } else {
      vErrors.push(err12);
    }
    errors++;
  }
  validate21.errors = vErrors;
  return errors === 0;
}
validate21.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
var pattern22 = new RegExp("^#[0-9a-fA-F]{6}$", "u");
function validate25(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate25.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.nodes === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "nodes" }, message: "must have required property 'nodes'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "nodes" || key0 === "edges" || key0 === "sections" || key0 === "colorBy" || key0 === "colors" || key0 === "edgeColorBy" || key0 === "edgeColors")) {
        const err2 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err2];
        } else {
          vErrors.push(err2);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("graph" !== data.as) {
        const err3 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "graph" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.nodes !== void 0) {
      let data1 = data.nodes;
      if (Array.isArray(data1)) {
        if (data1.length < 1) {
          const err4 = { instancePath: instancePath + "/nodes", schemaPath: "#/properties/nodes/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
          if (vErrors === null) {
            vErrors = [err4];
          } else {
            vErrors.push(err4);
          }
          errors++;
        }
        const len0 = data1.length;
        for (let i0 = 0; i0 < len0; i0++) {
          let data2 = data1[i0];
          if (typeof data2 === "string") {
            if (!pattern4.test(data2)) {
              const err5 = { instancePath: instancePath + "/nodes/" + i0, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
              if (vErrors === null) {
                vErrors = [err5];
              } else {
                vErrors.push(err5);
              }
              errors++;
            }
          } else {
            const err6 = { instancePath: instancePath + "/nodes/" + i0, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err6];
            } else {
              vErrors.push(err6);
            }
            errors++;
          }
        }
      } else {
        const err7 = { instancePath: instancePath + "/nodes", schemaPath: "#/properties/nodes/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err7];
        } else {
          vErrors.push(err7);
        }
        errors++;
      }
    }
    if (data.edges !== void 0) {
      let data3 = data.edges;
      if (Array.isArray(data3)) {
        const len1 = data3.length;
        for (let i1 = 0; i1 < len1; i1++) {
          let data4 = data3[i1];
          if (typeof data4 === "string") {
            if (!pattern4.test(data4)) {
              const err8 = { instancePath: instancePath + "/edges/" + i1, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
              if (vErrors === null) {
                vErrors = [err8];
              } else {
                vErrors.push(err8);
              }
              errors++;
            }
          } else {
            const err9 = { instancePath: instancePath + "/edges/" + i1, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err9];
            } else {
              vErrors.push(err9);
            }
            errors++;
          }
        }
      } else {
        const err10 = { instancePath: instancePath + "/edges", schemaPath: "#/properties/edges/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err10];
        } else {
          vErrors.push(err10);
        }
        errors++;
      }
    }
    if (data.sections !== void 0) {
      let data5 = data.sections;
      if (Array.isArray(data5)) {
        const len2 = data5.length;
        for (let i2 = 0; i2 < len2; i2++) {
          let data6 = data5[i2];
          if (typeof data6 === "string") {
            if (!pattern4.test(data6)) {
              const err11 = { instancePath: instancePath + "/sections/" + i2, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
              if (vErrors === null) {
                vErrors = [err11];
              } else {
                vErrors.push(err11);
              }
              errors++;
            }
          } else {
            const err12 = { instancePath: instancePath + "/sections/" + i2, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err12];
            } else {
              vErrors.push(err12);
            }
            errors++;
          }
        }
      } else {
        const err13 = { instancePath: instancePath + "/sections", schemaPath: "#/properties/sections/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err13];
        } else {
          vErrors.push(err13);
        }
        errors++;
      }
    }
    if (data.colorBy !== void 0) {
      let data7 = data.colorBy;
      if (typeof data7 === "string") {
        if (func2(data7) < 1) {
          const err14 = { instancePath: instancePath + "/colorBy", schemaPath: "#/properties/colorBy/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err14];
          } else {
            vErrors.push(err14);
          }
          errors++;
        }
      } else {
        const err15 = { instancePath: instancePath + "/colorBy", schemaPath: "#/properties/colorBy/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err15];
        } else {
          vErrors.push(err15);
        }
        errors++;
      }
    }
    if (data.colors !== void 0) {
      let data8 = data.colors;
      if (data8 && typeof data8 == "object" && !Array.isArray(data8)) {
        for (const key1 in data8) {
          let data9 = data8[key1];
          if (typeof data9 === "string") {
            if (!pattern22.test(data9)) {
              const err16 = { instancePath: instancePath + "/colors/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/colors/additionalProperties/pattern", keyword: "pattern", params: { pattern: "^#[0-9a-fA-F]{6}$" }, message: 'must match pattern "^#[0-9a-fA-F]{6}$"' };
              if (vErrors === null) {
                vErrors = [err16];
              } else {
                vErrors.push(err16);
              }
              errors++;
            }
          } else {
            const err17 = { instancePath: instancePath + "/colors/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/colors/additionalProperties/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err17];
            } else {
              vErrors.push(err17);
            }
            errors++;
          }
        }
      } else {
        const err18 = { instancePath: instancePath + "/colors", schemaPath: "#/properties/colors/type", keyword: "type", params: { type: "object" }, message: "must be object" };
        if (vErrors === null) {
          vErrors = [err18];
        } else {
          vErrors.push(err18);
        }
        errors++;
      }
    }
    if (data.edgeColorBy !== void 0) {
      let data10 = data.edgeColorBy;
      if (typeof data10 === "string") {
        if (func2(data10) < 1) {
          const err19 = { instancePath: instancePath + "/edgeColorBy", schemaPath: "#/properties/edgeColorBy/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err19];
          } else {
            vErrors.push(err19);
          }
          errors++;
        }
      } else {
        const err20 = { instancePath: instancePath + "/edgeColorBy", schemaPath: "#/properties/edgeColorBy/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err20];
        } else {
          vErrors.push(err20);
        }
        errors++;
      }
    }
    if (data.edgeColors !== void 0) {
      let data11 = data.edgeColors;
      if (data11 && typeof data11 == "object" && !Array.isArray(data11)) {
        for (const key2 in data11) {
          let data12 = data11[key2];
          if (typeof data12 === "string") {
            if (!pattern22.test(data12)) {
              const err21 = { instancePath: instancePath + "/edgeColors/" + key2.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/edgeColors/additionalProperties/pattern", keyword: "pattern", params: { pattern: "^#[0-9a-fA-F]{6}$" }, message: 'must match pattern "^#[0-9a-fA-F]{6}$"' };
              if (vErrors === null) {
                vErrors = [err21];
              } else {
                vErrors.push(err21);
              }
              errors++;
            }
          } else {
            const err22 = { instancePath: instancePath + "/edgeColors/" + key2.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/edgeColors/additionalProperties/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err22];
            } else {
              vErrors.push(err22);
            }
            errors++;
          }
        }
      } else {
        const err23 = { instancePath: instancePath + "/edgeColors", schemaPath: "#/properties/edgeColors/type", keyword: "type", params: { type: "object" }, message: "must be object" };
        if (vErrors === null) {
          vErrors = [err23];
        } else {
          vErrors.push(err23);
        }
        errors++;
      }
    }
  } else {
    const err24 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err24];
    } else {
      vErrors.push(err24);
    }
    errors++;
  }
  validate25.errors = vErrors;
  return errors === 0;
}
validate25.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate27(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate27.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.items === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "items" }, message: "must have required property 'items'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    if (data.groupBy === void 0) {
      const err2 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "groupBy" }, message: "must have required property 'groupBy'" };
      if (vErrors === null) {
        vErrors = [err2];
      } else {
        vErrors.push(err2);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "items" || key0 === "groupBy" || key0 === "columns" || key0 === "card")) {
        const err3 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("kanban" !== data.as) {
        const err4 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "kanban" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data1 = data.items;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err5 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.groupBy !== void 0) {
      let data2 = data.groupBy;
      if (typeof data2 === "string") {
        if (func2(data2) < 1) {
          const err7 = { instancePath: instancePath + "/groupBy", schemaPath: "#/properties/groupBy/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err7];
          } else {
            vErrors.push(err7);
          }
          errors++;
        }
      } else {
        const err8 = { instancePath: instancePath + "/groupBy", schemaPath: "#/properties/groupBy/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.columns !== void 0) {
      let data3 = data.columns;
      if (Array.isArray(data3)) {
        const len0 = data3.length;
        for (let i0 = 0; i0 < len0; i0++) {
          let data4 = data3[i0];
          if (typeof data4 === "string") {
            if (func2(data4) < 1) {
              const err9 = { instancePath: instancePath + "/columns/" + i0, schemaPath: "#/properties/columns/items/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
              if (vErrors === null) {
                vErrors = [err9];
              } else {
                vErrors.push(err9);
              }
              errors++;
            }
          } else {
            const err10 = { instancePath: instancePath + "/columns/" + i0, schemaPath: "#/properties/columns/items/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err10];
            } else {
              vErrors.push(err10);
            }
            errors++;
          }
        }
      } else {
        const err11 = { instancePath: instancePath + "/columns", schemaPath: "#/properties/columns/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err11];
        } else {
          vErrors.push(err11);
        }
        errors++;
      }
    }
    if (data.card !== void 0) {
      let data5 = data.card;
      if (Array.isArray(data5)) {
        const len1 = data5.length;
        for (let i1 = 0; i1 < len1; i1++) {
          let data6 = data5[i1];
          if (typeof data6 === "string") {
            if (func2(data6) < 1) {
              const err12 = { instancePath: instancePath + "/card/" + i1, schemaPath: "#/properties/card/items/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
              if (vErrors === null) {
                vErrors = [err12];
              } else {
                vErrors.push(err12);
              }
              errors++;
            }
          } else {
            const err13 = { instancePath: instancePath + "/card/" + i1, schemaPath: "#/properties/card/items/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err13];
            } else {
              vErrors.push(err13);
            }
            errors++;
          }
        }
      } else {
        const err14 = { instancePath: instancePath + "/card", schemaPath: "#/properties/card/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err14];
        } else {
          vErrors.push(err14);
        }
        errors++;
      }
    }
  } else {
    const err15 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err15];
    } else {
      vErrors.push(err15);
    }
    errors++;
  }
  validate27.errors = vErrors;
  return errors === 0;
}
validate27.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
var schema53 = { "type": "object", "additionalProperties": false, "required": ["as", "items", "start", "end"], "description": "\u30BF\u30A4\u30E0\u30E9\u30A4\u30F3\uFF08as: timeline\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u3001\u6B04 start \u304B\u3089\u6B04 end \u307E\u3067\u306E\u5E2F\u3067\u65E5\u4ED8\u306E\u8EF8\u306B\u4E26\u3079\u308B\uFF08\u65E5\u4ED8\u306F YYYY-MM-DD\uFF09", "properties": { "as": { "const": "timeline" }, "items": { "$ref": "#/$defs/id", "description": "\u5E2F\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "start": { "type": "string", "minLength": 1, "description": "\u59CB\u307E\u308A\u306E\u65E5\u4ED8\u306E\u6B04" }, "end": { "type": "string", "minLength": 1, "description": "\u7D42\u308F\u308A\u306E\u65E5\u4ED8\u306E\u6B04" }, "groupBy": { "type": "string", "minLength": 1, "description": "\u5E2F\u306E\u884C\u3092\u5206\u3051\u308B\u6B04" }, "scale": { "enum": ["day", "week", "month"], "description": "\u8EF8\u306E\u76EE\u76DB\u308A" } } };
function validate29(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate29.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.items === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "items" }, message: "must have required property 'items'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    if (data.start === void 0) {
      const err2 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "start" }, message: "must have required property 'start'" };
      if (vErrors === null) {
        vErrors = [err2];
      } else {
        vErrors.push(err2);
      }
      errors++;
    }
    if (data.end === void 0) {
      const err3 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "end" }, message: "must have required property 'end'" };
      if (vErrors === null) {
        vErrors = [err3];
      } else {
        vErrors.push(err3);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "items" || key0 === "start" || key0 === "end" || key0 === "groupBy" || key0 === "scale")) {
        const err4 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("timeline" !== data.as) {
        const err5 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "timeline" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err5];
        } else {
          vErrors.push(err5);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data1 = data.items;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err6 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err6];
          } else {
            vErrors.push(err6);
          }
          errors++;
        }
      } else {
        const err7 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err7];
        } else {
          vErrors.push(err7);
        }
        errors++;
      }
    }
    if (data.start !== void 0) {
      let data2 = data.start;
      if (typeof data2 === "string") {
        if (func2(data2) < 1) {
          const err8 = { instancePath: instancePath + "/start", schemaPath: "#/properties/start/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err8];
          } else {
            vErrors.push(err8);
          }
          errors++;
        }
      } else {
        const err9 = { instancePath: instancePath + "/start", schemaPath: "#/properties/start/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err9];
        } else {
          vErrors.push(err9);
        }
        errors++;
      }
    }
    if (data.end !== void 0) {
      let data3 = data.end;
      if (typeof data3 === "string") {
        if (func2(data3) < 1) {
          const err10 = { instancePath: instancePath + "/end", schemaPath: "#/properties/end/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err10];
          } else {
            vErrors.push(err10);
          }
          errors++;
        }
      } else {
        const err11 = { instancePath: instancePath + "/end", schemaPath: "#/properties/end/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err11];
        } else {
          vErrors.push(err11);
        }
        errors++;
      }
    }
    if (data.groupBy !== void 0) {
      let data4 = data.groupBy;
      if (typeof data4 === "string") {
        if (func2(data4) < 1) {
          const err12 = { instancePath: instancePath + "/groupBy", schemaPath: "#/properties/groupBy/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err12];
          } else {
            vErrors.push(err12);
          }
          errors++;
        }
      } else {
        const err13 = { instancePath: instancePath + "/groupBy", schemaPath: "#/properties/groupBy/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err13];
        } else {
          vErrors.push(err13);
        }
        errors++;
      }
    }
    if (data.scale !== void 0) {
      let data5 = data.scale;
      if (!(data5 === "day" || data5 === "week" || data5 === "month")) {
        const err14 = { instancePath: instancePath + "/scale", schemaPath: "#/properties/scale/enum", keyword: "enum", params: { allowedValues: schema53.properties.scale.enum }, message: "must be equal to one of the allowed values" };
        if (vErrors === null) {
          vErrors = [err14];
        } else {
          vErrors.push(err14);
        }
        errors++;
      }
    }
  } else {
    const err15 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err15];
    } else {
      vErrors.push(err15);
    }
    errors++;
  }
  validate29.errors = vErrors;
  return errors === 0;
}
validate29.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate31(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate31.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.items === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "items" }, message: "must have required property 'items'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    if (data.date === void 0) {
      const err2 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "date" }, message: "must have required property 'date'" };
      if (vErrors === null) {
        vErrors = [err2];
      } else {
        vErrors.push(err2);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "items" || key0 === "date" || key0 === "end")) {
        const err3 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("calendar" !== data.as) {
        const err4 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "calendar" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data1 = data.items;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err5 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.date !== void 0) {
      let data2 = data.date;
      if (typeof data2 === "string") {
        if (func2(data2) < 1) {
          const err7 = { instancePath: instancePath + "/date", schemaPath: "#/properties/date/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err7];
          } else {
            vErrors.push(err7);
          }
          errors++;
        }
      } else {
        const err8 = { instancePath: instancePath + "/date", schemaPath: "#/properties/date/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.end !== void 0) {
      let data3 = data.end;
      if (typeof data3 === "string") {
        if (func2(data3) < 1) {
          const err9 = { instancePath: instancePath + "/end", schemaPath: "#/properties/end/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err9];
          } else {
            vErrors.push(err9);
          }
          errors++;
        }
      } else {
        const err10 = { instancePath: instancePath + "/end", schemaPath: "#/properties/end/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err10];
        } else {
          vErrors.push(err10);
        }
        errors++;
      }
    }
  } else {
    const err11 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err11];
    } else {
      vErrors.push(err11);
    }
    errors++;
  }
  validate31.errors = vErrors;
  return errors === 0;
}
validate31.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate33(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate33.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.items === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "items" }, message: "must have required property 'items'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "items" || key0 === "columns" || key0 === "sort" || key0 === "groupBy" || key0 === "hide")) {
        const err2 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err2];
        } else {
          vErrors.push(err2);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("table" !== data.as) {
        const err3 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "table" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data1 = data.items;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err4 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err4];
          } else {
            vErrors.push(err4);
          }
          errors++;
        }
      } else {
        const err5 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err5];
        } else {
          vErrors.push(err5);
        }
        errors++;
      }
    }
    if (data.columns !== void 0) {
      let data2 = data.columns;
      if (Array.isArray(data2)) {
        const len0 = data2.length;
        for (let i0 = 0; i0 < len0; i0++) {
          let data3 = data2[i0];
          if (typeof data3 === "string") {
            if (func2(data3) < 1) {
              const err6 = { instancePath: instancePath + "/columns/" + i0, schemaPath: "#/properties/columns/items/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
              if (vErrors === null) {
                vErrors = [err6];
              } else {
                vErrors.push(err6);
              }
              errors++;
            }
          } else {
            const err7 = { instancePath: instancePath + "/columns/" + i0, schemaPath: "#/properties/columns/items/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err7];
            } else {
              vErrors.push(err7);
            }
            errors++;
          }
        }
      } else {
        const err8 = { instancePath: instancePath + "/columns", schemaPath: "#/properties/columns/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.sort !== void 0) {
      let data4 = data.sort;
      if (Array.isArray(data4)) {
        const len1 = data4.length;
        for (let i1 = 0; i1 < len1; i1++) {
          let data5 = data4[i1];
          if (data5 && typeof data5 == "object" && !Array.isArray(data5)) {
            if (data5.by === void 0) {
              const err9 = { instancePath: instancePath + "/sort/" + i1, schemaPath: "#/properties/sort/items/required", keyword: "required", params: { missingProperty: "by" }, message: "must have required property 'by'" };
              if (vErrors === null) {
                vErrors = [err9];
              } else {
                vErrors.push(err9);
              }
              errors++;
            }
            for (const key1 in data5) {
              if (!(key1 === "by" || key1 === "desc")) {
                const err10 = { instancePath: instancePath + "/sort/" + i1, schemaPath: "#/properties/sort/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key1 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err10];
                } else {
                  vErrors.push(err10);
                }
                errors++;
              }
            }
            if (data5.by !== void 0) {
              let data6 = data5.by;
              if (typeof data6 === "string") {
                if (func2(data6) < 1) {
                  const err11 = { instancePath: instancePath + "/sort/" + i1 + "/by", schemaPath: "#/properties/sort/items/properties/by/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err11];
                  } else {
                    vErrors.push(err11);
                  }
                  errors++;
                }
              } else {
                const err12 = { instancePath: instancePath + "/sort/" + i1 + "/by", schemaPath: "#/properties/sort/items/properties/by/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err12];
                } else {
                  vErrors.push(err12);
                }
                errors++;
              }
            }
            if (data5.desc !== void 0) {
              if (typeof data5.desc !== "boolean") {
                const err13 = { instancePath: instancePath + "/sort/" + i1 + "/desc", schemaPath: "#/properties/sort/items/properties/desc/type", keyword: "type", params: { type: "boolean" }, message: "must be boolean" };
                if (vErrors === null) {
                  vErrors = [err13];
                } else {
                  vErrors.push(err13);
                }
                errors++;
              }
            }
          } else {
            const err14 = { instancePath: instancePath + "/sort/" + i1, schemaPath: "#/properties/sort/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err14];
            } else {
              vErrors.push(err14);
            }
            errors++;
          }
        }
      } else {
        const err15 = { instancePath: instancePath + "/sort", schemaPath: "#/properties/sort/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err15];
        } else {
          vErrors.push(err15);
        }
        errors++;
      }
    }
    if (data.groupBy !== void 0) {
      let data8 = data.groupBy;
      if (typeof data8 === "string") {
        if (func2(data8) < 1) {
          const err16 = { instancePath: instancePath + "/groupBy", schemaPath: "#/properties/groupBy/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err16];
          } else {
            vErrors.push(err16);
          }
          errors++;
        }
      } else {
        const err17 = { instancePath: instancePath + "/groupBy", schemaPath: "#/properties/groupBy/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err17];
        } else {
          vErrors.push(err17);
        }
        errors++;
      }
    }
    if (data.hide !== void 0) {
      let data9 = data.hide;
      if (Array.isArray(data9)) {
        const len2 = data9.length;
        for (let i2 = 0; i2 < len2; i2++) {
          let data10 = data9[i2];
          if (typeof data10 === "string") {
            if (func2(data10) < 1) {
              const err18 = { instancePath: instancePath + "/hide/" + i2, schemaPath: "#/properties/hide/items/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
              if (vErrors === null) {
                vErrors = [err18];
              } else {
                vErrors.push(err18);
              }
              errors++;
            }
          } else {
            const err19 = { instancePath: instancePath + "/hide/" + i2, schemaPath: "#/properties/hide/items/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err19];
            } else {
              vErrors.push(err19);
            }
            errors++;
          }
        }
      } else {
        const err20 = { instancePath: instancePath + "/hide", schemaPath: "#/properties/hide/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err20];
        } else {
          vErrors.push(err20);
        }
        errors++;
      }
    }
  } else {
    const err21 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err21];
    } else {
      vErrors.push(err21);
    }
    errors++;
  }
  validate33.errors = vErrors;
  return errors === 0;
}
validate33.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate35(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate35.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.items === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "items" }, message: "must have required property 'items'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "items" || key0 === "fields")) {
        const err2 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err2];
        } else {
          vErrors.push(err2);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("form" !== data.as) {
        const err3 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "form" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data1 = data.items;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err4 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err4];
          } else {
            vErrors.push(err4);
          }
          errors++;
        }
      } else {
        const err5 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err5];
        } else {
          vErrors.push(err5);
        }
        errors++;
      }
    }
    if (data.fields !== void 0) {
      let data2 = data.fields;
      if (Array.isArray(data2)) {
        const len0 = data2.length;
        for (let i0 = 0; i0 < len0; i0++) {
          let data3 = data2[i0];
          if (typeof data3 === "string") {
            if (func2(data3) < 1) {
              const err6 = { instancePath: instancePath + "/fields/" + i0, schemaPath: "#/properties/fields/items/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
              if (vErrors === null) {
                vErrors = [err6];
              } else {
                vErrors.push(err6);
              }
              errors++;
            }
          } else {
            const err7 = { instancePath: instancePath + "/fields/" + i0, schemaPath: "#/properties/fields/items/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err7];
            } else {
              vErrors.push(err7);
            }
            errors++;
          }
        }
      } else {
        const err8 = { instancePath: instancePath + "/fields", schemaPath: "#/properties/fields/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
  } else {
    const err9 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err9];
    } else {
      vErrors.push(err9);
    }
    errors++;
  }
  validate35.errors = vErrors;
  return errors === 0;
}
validate35.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate37(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate37.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.rows === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "rows" }, message: "must have required property 'rows'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    if (data.columns === void 0) {
      const err2 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "columns" }, message: "must have required property 'columns'" };
      if (vErrors === null) {
        vErrors = [err2];
      } else {
        vErrors.push(err2);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "rows" || key0 === "columns")) {
        const err3 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("matrix" !== data.as) {
        const err4 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "matrix" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.rows !== void 0) {
      let data1 = data.rows;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err5 = { instancePath: instancePath + "/rows", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/rows", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.columns !== void 0) {
      let data2 = data.columns;
      if (typeof data2 === "string") {
        if (!pattern4.test(data2)) {
          const err7 = { instancePath: instancePath + "/columns", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err7];
          } else {
            vErrors.push(err7);
          }
          errors++;
        }
      } else {
        const err8 = { instancePath: instancePath + "/columns", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
  } else {
    const err9 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err9];
    } else {
      vErrors.push(err9);
    }
    errors++;
  }
  validate37.errors = vErrors;
  return errors === 0;
}
validate37.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
var schema64 = { "type": "object", "additionalProperties": false, "required": ["as", "items", "parent"], "description": "\u30DE\u30A4\u30F3\u30C9\u30DE\u30C3\u30D7\uFF08as: mindmap\uFF09\u30021 \u3064\u306E\u9805\u76EE\u306E\u7A2E\u985E\u3092\u3001\u6B04 parent \u306B\u66F8\u3044\u305F\u89AA\u306E\u9805\u76EE\u306E ID \u3067\u3064\u306A\u3044\u3060\u6728\u306B\u3057\u3066\u3001\u4E2D\u5FC3\u304B\u3089\u679D\u3067\u5E83\u3052\u308B\u3002\u70B9\u306E\u8B58\u5225\u306F\u9805\u76EE\u306E ID\u3002\u89AA\u306E\u7121\u3044\u9805\u76EE\u304C\u4E2D\u5FC3\u306E\u3059\u3050\u5916\u306E\u679D\u306B\u306A\u308B\u3002\u679D\u3092\u5225\u306E\u89AA\u3078\u52D5\u304B\u3059\u3068\u3001\u305D\u306E\u6B04\u306E\u5024\u3060\u3051\u304C\u5909\u308F\u308A\u3001\u9805\u76EE\u306E ID \u306F\u5909\u308F\u3089\u306A\u3044\u3002\u89AA\u5B50\u306F\u5F15\u7528\u3067\u306F\u306A\u304F\u3001\u679D\u306E\u5834\u6240\u3084\u4E26\u3073\u306F\u5DE5\u7A0B\u306E\u9806\u3084\u4F9D\u5B58\u3067\u306F\u306A\u3044", "properties": { "as": { "const": "mindmap" }, "items": { "$ref": "#/$defs/id", "description": "\u679D\u306B\u3059\u308B\u9805\u76EE\u306E\u7A2E\u985E" }, "parent": { "type": "string", "minLength": 1, "description": "\u89AA\u306E\u9805\u76EE\u306E ID \u3092\u6301\u3064\u6B04\u3002\u89AA\u306F\u540C\u3058\u7A2E\u985E\u306E\u5B9F\u5728\u3059\u308B\u9805\u76EE\u3067\u3001\u81EA\u5206\u3084\u5B50\u5B6B\u306F\u89AA\u306B\u3067\u304D\u306A\u3044\u3002\u7121\u3051\u308C\u3070\u6839\u306E\u679D\u3002id\u30FBname\u30FBversion\u30FBcites \u3068 colorBy \u306E\u6B04\u306F\u4F7F\u3048\u306A\u3044" }, "layout": { "enum": ["radial", "right", "tree"], "description": "\u679D\u306E\u5E83\u3052\u65B9\u3002radial \u306F\u4E2D\u5FC3\u304B\u3089\u56DB\u65B9\u3001right \u306F\u53F3\u3078\u3001tree \u306F\u4E0A\u304B\u3089\u4E0B\u3078\u3002\u66F8\u304B\u306A\u3051\u308C\u3070\u9053\u5177\u304C\u9078\u3076\u3002\u898B\u3048\u65B9\u3060\u3051\u3067\u3001\u9805\u76EE\u306E\u4E2D\u8EAB\u3084\u95A2\u4FC2\u306F\u5909\u3048\u306A\u3044" }, "colorBy": { "type": "string", "minLength": 1, "description": "\u679D\u306E\u8272\u3092\u5206\u3051\u308B\u6B04" }, "colors": { "type": "object", "additionalProperties": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" }, "description": "colorBy \u306E\u5024 \u2192 \u8272\u3002\u7121\u3044\u5024\u306F\u9053\u5177\u304C\u9078\u3076" } } };
function validate39(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate39.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.as === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "as" }, message: "must have required property 'as'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.items === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "items" }, message: "must have required property 'items'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    if (data.parent === void 0) {
      const err2 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "parent" }, message: "must have required property 'parent'" };
      if (vErrors === null) {
        vErrors = [err2];
      } else {
        vErrors.push(err2);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "as" || key0 === "items" || key0 === "parent" || key0 === "layout" || key0 === "colorBy" || key0 === "colors")) {
        const err3 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err3];
        } else {
          vErrors.push(err3);
        }
        errors++;
      }
    }
    if (data.as !== void 0) {
      if ("mindmap" !== data.as) {
        const err4 = { instancePath: instancePath + "/as", schemaPath: "#/properties/as/const", keyword: "const", params: { allowedValue: "mindmap" }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data1 = data.items;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err5 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/items", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.parent !== void 0) {
      let data2 = data.parent;
      if (typeof data2 === "string") {
        if (func2(data2) < 1) {
          const err7 = { instancePath: instancePath + "/parent", schemaPath: "#/properties/parent/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err7];
          } else {
            vErrors.push(err7);
          }
          errors++;
        }
      } else {
        const err8 = { instancePath: instancePath + "/parent", schemaPath: "#/properties/parent/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.layout !== void 0) {
      let data3 = data.layout;
      if (!(data3 === "radial" || data3 === "right" || data3 === "tree")) {
        const err9 = { instancePath: instancePath + "/layout", schemaPath: "#/properties/layout/enum", keyword: "enum", params: { allowedValues: schema64.properties.layout.enum }, message: "must be equal to one of the allowed values" };
        if (vErrors === null) {
          vErrors = [err9];
        } else {
          vErrors.push(err9);
        }
        errors++;
      }
    }
    if (data.colorBy !== void 0) {
      let data4 = data.colorBy;
      if (typeof data4 === "string") {
        if (func2(data4) < 1) {
          const err10 = { instancePath: instancePath + "/colorBy", schemaPath: "#/properties/colorBy/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err10];
          } else {
            vErrors.push(err10);
          }
          errors++;
        }
      } else {
        const err11 = { instancePath: instancePath + "/colorBy", schemaPath: "#/properties/colorBy/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err11];
        } else {
          vErrors.push(err11);
        }
        errors++;
      }
    }
    if (data.colors !== void 0) {
      let data5 = data.colors;
      if (data5 && typeof data5 == "object" && !Array.isArray(data5)) {
        for (const key1 in data5) {
          let data6 = data5[key1];
          if (typeof data6 === "string") {
            if (!pattern22.test(data6)) {
              const err12 = { instancePath: instancePath + "/colors/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/colors/additionalProperties/pattern", keyword: "pattern", params: { pattern: "^#[0-9a-fA-F]{6}$" }, message: 'must match pattern "^#[0-9a-fA-F]{6}$"' };
              if (vErrors === null) {
                vErrors = [err12];
              } else {
                vErrors.push(err12);
              }
              errors++;
            }
          } else {
            const err13 = { instancePath: instancePath + "/colors/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/colors/additionalProperties/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err13];
            } else {
              vErrors.push(err13);
            }
            errors++;
          }
        }
      } else {
        const err14 = { instancePath: instancePath + "/colors", schemaPath: "#/properties/colors/type", keyword: "type", params: { type: "object" }, message: "must be object" };
        if (vErrors === null) {
          vErrors = [err14];
        } else {
          vErrors.push(err14);
        }
        errors++;
      }
    }
  } else {
    const err15 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err15];
    } else {
      vErrors.push(err15);
    }
    errors++;
  }
  validate39.errors = vErrors;
  return errors === 0;
}
validate39.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate24(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate24.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  const _errs0 = errors;
  let valid0 = false;
  let passing0 = null;
  const _errs1 = errors;
  if (!validate25(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
    vErrors = vErrors === null ? validate25.errors : vErrors.concat(validate25.errors);
    errors = vErrors.length;
  }
  var _valid0 = _errs1 === errors;
  if (_valid0) {
    valid0 = true;
    passing0 = 0;
    var props0 = true;
  }
  const _errs2 = errors;
  if (!validate27(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
    vErrors = vErrors === null ? validate27.errors : vErrors.concat(validate27.errors);
    errors = vErrors.length;
  }
  var _valid0 = _errs2 === errors;
  if (_valid0 && valid0) {
    valid0 = false;
    passing0 = [passing0, 1];
  } else {
    if (_valid0) {
      valid0 = true;
      passing0 = 1;
      if (props0 !== true) {
        props0 = true;
      }
    }
    const _errs3 = errors;
    if (!validate29(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
      vErrors = vErrors === null ? validate29.errors : vErrors.concat(validate29.errors);
      errors = vErrors.length;
    }
    var _valid0 = _errs3 === errors;
    if (_valid0 && valid0) {
      valid0 = false;
      passing0 = [passing0, 2];
    } else {
      if (_valid0) {
        valid0 = true;
        passing0 = 2;
        if (props0 !== true) {
          props0 = true;
        }
      }
      const _errs4 = errors;
      if (!validate31(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
        vErrors = vErrors === null ? validate31.errors : vErrors.concat(validate31.errors);
        errors = vErrors.length;
      }
      var _valid0 = _errs4 === errors;
      if (_valid0 && valid0) {
        valid0 = false;
        passing0 = [passing0, 3];
      } else {
        if (_valid0) {
          valid0 = true;
          passing0 = 3;
          if (props0 !== true) {
            props0 = true;
          }
        }
        const _errs5 = errors;
        if (!validate33(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
          vErrors = vErrors === null ? validate33.errors : vErrors.concat(validate33.errors);
          errors = vErrors.length;
        }
        var _valid0 = _errs5 === errors;
        if (_valid0 && valid0) {
          valid0 = false;
          passing0 = [passing0, 4];
        } else {
          if (_valid0) {
            valid0 = true;
            passing0 = 4;
            if (props0 !== true) {
              props0 = true;
            }
          }
          const _errs6 = errors;
          if (!validate35(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
            vErrors = vErrors === null ? validate35.errors : vErrors.concat(validate35.errors);
            errors = vErrors.length;
          }
          var _valid0 = _errs6 === errors;
          if (_valid0 && valid0) {
            valid0 = false;
            passing0 = [passing0, 5];
          } else {
            if (_valid0) {
              valid0 = true;
              passing0 = 5;
              if (props0 !== true) {
                props0 = true;
              }
            }
            const _errs7 = errors;
            if (!validate37(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
              vErrors = vErrors === null ? validate37.errors : vErrors.concat(validate37.errors);
              errors = vErrors.length;
            }
            var _valid0 = _errs7 === errors;
            if (_valid0 && valid0) {
              valid0 = false;
              passing0 = [passing0, 6];
            } else {
              if (_valid0) {
                valid0 = true;
                passing0 = 6;
                if (props0 !== true) {
                  props0 = true;
                }
              }
              const _errs8 = errors;
              if (!validate39(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
                vErrors = vErrors === null ? validate39.errors : vErrors.concat(validate39.errors);
                errors = vErrors.length;
              }
              var _valid0 = _errs8 === errors;
              if (_valid0 && valid0) {
                valid0 = false;
                passing0 = [passing0, 7];
              } else {
                if (_valid0) {
                  valid0 = true;
                  passing0 = 7;
                  if (props0 !== true) {
                    props0 = true;
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  if (!valid0) {
    const err0 = { instancePath, schemaPath: "#/oneOf", keyword: "oneOf", params: { passingSchemas: passing0 }, message: "must match exactly one schema in oneOf" };
    if (vErrors === null) {
      vErrors = [err0];
    } else {
      vErrors.push(err0);
    }
    errors++;
  } else {
    errors = _errs0;
    if (vErrors !== null) {
      if (_errs0) {
        vErrors.length = _errs0;
      } else {
        vErrors = null;
      }
    }
  }
  validate24.errors = vErrors;
  evaluated0.props = props0;
  return errors === 0;
}
validate24.evaluated = { "dynamicProps": true, "dynamicItems": false };
function validate23(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate23.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  const _errs0 = errors;
  let valid0 = false;
  let passing0 = null;
  const _errs1 = errors;
  if (!validate24(data, { instancePath, parentData, parentDataProperty, rootData, dynamicAnchors })) {
    vErrors = vErrors === null ? validate24.errors : vErrors.concat(validate24.errors);
    errors = vErrors.length;
  } else {
    var props0 = validate24.evaluated.props;
  }
  var _valid0 = _errs1 === errors;
  if (_valid0) {
    valid0 = true;
    passing0 = 0;
  }
  const _errs2 = errors;
  if (Array.isArray(data)) {
    if (data.length < 1) {
      const err0 = { instancePath, schemaPath: "#/oneOf/1/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    const len0 = data.length;
    for (let i0 = 0; i0 < len0; i0++) {
      if (!validate24(data[i0], { instancePath: instancePath + "/" + i0, parentData: data, parentDataProperty: i0, rootData, dynamicAnchors })) {
        vErrors = vErrors === null ? validate24.errors : vErrors.concat(validate24.errors);
        errors = vErrors.length;
      }
    }
  } else {
    const err1 = { instancePath, schemaPath: "#/oneOf/1/type", keyword: "type", params: { type: "array" }, message: "must be array" };
    if (vErrors === null) {
      vErrors = [err1];
    } else {
      vErrors.push(err1);
    }
    errors++;
  }
  var _valid0 = _errs2 === errors;
  if (_valid0 && valid0) {
    valid0 = false;
    passing0 = [passing0, 1];
  } else {
    if (_valid0) {
      valid0 = true;
      passing0 = 1;
      var items0 = true;
    }
  }
  if (!valid0) {
    const err2 = { instancePath, schemaPath: "#/oneOf", keyword: "oneOf", params: { passingSchemas: passing0 }, message: "must match exactly one schema in oneOf" };
    if (vErrors === null) {
      vErrors = [err2];
    } else {
      vErrors.push(err2);
    }
    errors++;
  } else {
    errors = _errs0;
    if (vErrors !== null) {
      if (_errs0) {
        vErrors.length = _errs0;
      } else {
        vErrors = null;
      }
    }
  }
  validate23.errors = vErrors;
  evaluated0.props = props0;
  evaluated0.items = items0;
  return errors === 0;
}
validate23.evaluated = { "dynamicProps": true, "dynamicItems": true };
var func0 = require_equal().default;
function validate44(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate44.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.name === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.run === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "run" }, message: "must have required property 'run'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "name" || key0 === "run" || key0 === "limitSeconds" || key0 === "phases")) {
        const err2 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err2];
        } else {
          vErrors.push(err2);
        }
        errors++;
      }
    }
    if (data.name !== void 0) {
      let data0 = data.name;
      if (typeof data0 === "string") {
        if (func2(data0) < 1) {
          const err3 = { instancePath: instancePath + "/name", schemaPath: "#/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err3];
          } else {
            vErrors.push(err3);
          }
          errors++;
        }
      } else {
        const err4 = { instancePath: instancePath + "/name", schemaPath: "#/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.run !== void 0) {
      let data1 = data.run;
      if (typeof data1 === "string") {
        if (func2(data1) < 1) {
          const err5 = { instancePath: instancePath + "/run", schemaPath: "#/properties/run/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/run", schemaPath: "#/properties/run/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.limitSeconds !== void 0) {
      let data2 = data.limitSeconds;
      if (typeof data2 == "number") {
        if (data2 <= 0 || isNaN(data2)) {
          const err7 = { instancePath: instancePath + "/limitSeconds", schemaPath: "#/properties/limitSeconds/exclusiveMinimum", keyword: "exclusiveMinimum", params: { comparison: ">", limit: 0 }, message: "must be > 0" };
          if (vErrors === null) {
            vErrors = [err7];
          } else {
            vErrors.push(err7);
          }
          errors++;
        }
      } else {
        const err8 = { instancePath: instancePath + "/limitSeconds", schemaPath: "#/properties/limitSeconds/type", keyword: "type", params: { type: "number" }, message: "must be number" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.phases !== void 0) {
      let data3 = data.phases;
      if (Array.isArray(data3)) {
        if (data3.length < 1) {
          const err9 = { instancePath: instancePath + "/phases", schemaPath: "#/properties/phases/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
          if (vErrors === null) {
            vErrors = [err9];
          } else {
            vErrors.push(err9);
          }
          errors++;
        }
        const len0 = data3.length;
        for (let i0 = 0; i0 < len0; i0++) {
          let data4 = data3[i0];
          if (typeof data4 === "string") {
            if (!pattern4.test(data4)) {
              const err10 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
              if (vErrors === null) {
                vErrors = [err10];
              } else {
                vErrors.push(err10);
              }
              errors++;
            }
          } else {
            const err11 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err11];
            } else {
              vErrors.push(err11);
            }
            errors++;
          }
        }
        let i1 = data3.length;
        let j0;
        if (i1 > 1) {
          outer0: for (; i1--; ) {
            for (j0 = i1; j0--; ) {
              if (func0(data3[i1], data3[j0])) {
                const err12 = { instancePath: instancePath + "/phases", schemaPath: "#/properties/phases/uniqueItems", keyword: "uniqueItems", params: { i: i1, j: j0 }, message: "must NOT have duplicate items (items ## " + j0 + " and " + i1 + " are identical)" };
                if (vErrors === null) {
                  vErrors = [err12];
                } else {
                  vErrors.push(err12);
                }
                errors++;
                break outer0;
              }
            }
          }
        }
      } else {
        const err13 = { instancePath: instancePath + "/phases", schemaPath: "#/properties/phases/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err13];
        } else {
          vErrors.push(err13);
        }
        errors++;
      }
    }
  } else {
    const err14 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err14];
    } else {
      vErrors.push(err14);
    }
    errors++;
  }
  validate44.errors = vErrors;
  return errors === 0;
}
validate44.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
var pattern50 = new RegExp("^(?!/)(?![\\s\\S]*\\.\\.)[^\\\\\\r\\n\\u2028\\u2029]+$", "u");
function validate46(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate46.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.id === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.name === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!(key0 === "id" || key0 === "name" || key0 === "text" || key0 === "gates" || key0 === "paths")) {
        const err2 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err2];
        } else {
          vErrors.push(err2);
        }
        errors++;
      }
    }
    if (data.id !== void 0) {
      let data0 = data.id;
      if (typeof data0 === "string") {
        if (!pattern4.test(data0)) {
          const err3 = { instancePath: instancePath + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err3];
          } else {
            vErrors.push(err3);
          }
          errors++;
        }
      } else {
        const err4 = { instancePath: instancePath + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err4];
        } else {
          vErrors.push(err4);
        }
        errors++;
      }
    }
    if (data.name !== void 0) {
      let data1 = data.name;
      if (typeof data1 === "string") {
        if (func2(data1) < 1) {
          const err5 = { instancePath: instancePath + "/name", schemaPath: "#/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err5];
          } else {
            vErrors.push(err5);
          }
          errors++;
        }
      } else {
        const err6 = { instancePath: instancePath + "/name", schemaPath: "#/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err6];
        } else {
          vErrors.push(err6);
        }
        errors++;
      }
    }
    if (data.text !== void 0) {
      let data2 = data.text;
      if (typeof data2 === "string") {
        if (func2(data2) < 1) {
          const err7 = { instancePath: instancePath + "/text", schemaPath: "#/properties/text/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err7];
          } else {
            vErrors.push(err7);
          }
          errors++;
        }
      } else {
        const err8 = { instancePath: instancePath + "/text", schemaPath: "#/properties/text/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.gates !== void 0) {
      let data3 = data.gates;
      if (Array.isArray(data3)) {
        const len0 = data3.length;
        for (let i0 = 0; i0 < len0; i0++) {
          if (!validate44(data3[i0], { instancePath: instancePath + "/gates/" + i0, parentData: data3, parentDataProperty: i0, rootData, dynamicAnchors })) {
            vErrors = vErrors === null ? validate44.errors : vErrors.concat(validate44.errors);
            errors = vErrors.length;
          }
        }
      } else {
        const err9 = { instancePath: instancePath + "/gates", schemaPath: "#/properties/gates/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err9];
        } else {
          vErrors.push(err9);
        }
        errors++;
      }
    }
    if (data.paths !== void 0) {
      let data5 = data.paths;
      if (data5 && typeof data5 == "object" && !Array.isArray(data5)) {
        for (const key1 in data5) {
          let data6 = data5[key1];
          if (typeof data6 === "string") {
            if (func2(data6) < 1) {
              const err10 = { instancePath: instancePath + "/paths/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/paths/additionalProperties/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
              if (vErrors === null) {
                vErrors = [err10];
              } else {
                vErrors.push(err10);
              }
              errors++;
            }
            if (!pattern50.test(data6)) {
              const err11 = { instancePath: instancePath + "/paths/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/paths/additionalProperties/pattern", keyword: "pattern", params: { pattern: "^(?!/)(?![\\s\\S]*\\.\\.)[^\\\\\\r\\n\\u2028\\u2029]+$" }, message: 'must match pattern "^(?!/)(?![\\s\\S]*\\.\\.)[^\\\\\\r\\n\\u2028\\u2029]+$"' };
              if (vErrors === null) {
                vErrors = [err11];
              } else {
                vErrors.push(err11);
              }
              errors++;
            }
          } else {
            const err12 = { instancePath: instancePath + "/paths/" + key1.replace(/~/g, "~0").replace(/\//g, "~1"), schemaPath: "#/properties/paths/additionalProperties/type", keyword: "type", params: { type: "string" }, message: "must be string" };
            if (vErrors === null) {
              vErrors = [err12];
            } else {
              vErrors.push(err12);
            }
            errors++;
          }
        }
      } else {
        const err13 = { instancePath: instancePath + "/paths", schemaPath: "#/properties/paths/type", keyword: "type", params: { type: "object" }, message: "must be object" };
        if (vErrors === null) {
          vErrors = [err13];
        } else {
          vErrors.push(err13);
        }
        errors++;
      }
    }
  } else {
    const err14 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err14];
    } else {
      vErrors.push(err14);
    }
    errors++;
  }
  validate46.errors = vErrors;
  return errors === 0;
}
validate46.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
function validate20(data, { instancePath = "", parentData, parentDataProperty, rootData = data, dynamicAnchors = {} } = {}) {
  ;
  let vErrors = null;
  let errors = 0;
  const evaluated0 = validate20.evaluated;
  if (evaluated0.dynamicProps) {
    evaluated0.props = void 0;
  }
  if (evaluated0.dynamicItems) {
    evaluated0.items = void 0;
  }
  if (data && typeof data == "object" && !Array.isArray(data)) {
    if (data.format === void 0) {
      const err0 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "format" }, message: "must have required property 'format'" };
      if (vErrors === null) {
        vErrors = [err0];
      } else {
        vErrors.push(err0);
      }
      errors++;
    }
    if (data.id === void 0) {
      const err1 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
      if (vErrors === null) {
        vErrors = [err1];
      } else {
        vErrors.push(err1);
      }
      errors++;
    }
    if (data.version === void 0) {
      const err2 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "version" }, message: "must have required property 'version'" };
      if (vErrors === null) {
        vErrors = [err2];
      } else {
        vErrors.push(err2);
      }
      errors++;
    }
    if (data.title === void 0) {
      const err3 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "title" }, message: "must have required property 'title'" };
      if (vErrors === null) {
        vErrors = [err3];
      } else {
        vErrors.push(err3);
      }
      errors++;
    }
    if (data.purpose === void 0) {
      const err4 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "purpose" }, message: "must have required property 'purpose'" };
      if (vErrors === null) {
        vErrors = [err4];
      } else {
        vErrors.push(err4);
      }
      errors++;
    }
    if (data.phases === void 0) {
      const err5 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "phases" }, message: "must have required property 'phases'" };
      if (vErrors === null) {
        vErrors = [err5];
      } else {
        vErrors.push(err5);
      }
      errors++;
    }
    if (data.deliverables === void 0) {
      const err6 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "deliverables" }, message: "must have required property 'deliverables'" };
      if (vErrors === null) {
        vErrors = [err6];
      } else {
        vErrors.push(err6);
      }
      errors++;
    }
    if (data.acceptance === void 0) {
      const err7 = { instancePath, schemaPath: "#/required", keyword: "required", params: { missingProperty: "acceptance" }, message: "must have required property 'acceptance'" };
      if (vErrors === null) {
        vErrors = [err7];
      } else {
        vErrors.push(err7);
      }
      errors++;
    }
    for (const key0 in data) {
      if (!func1.call(schema31.properties, key0)) {
        const err8 = { instancePath, schemaPath: "#/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key0 }, message: "must NOT have additional properties" };
        if (vErrors === null) {
          vErrors = [err8];
        } else {
          vErrors.push(err8);
        }
        errors++;
      }
    }
    if (data.format !== void 0) {
      let data0 = data.format;
      if (!(data0 === 1 || data0 === 2)) {
        const err9 = { instancePath: instancePath + "/format", schemaPath: "#/properties/format/enum", keyword: "enum", params: { allowedValues: schema31.properties.format.enum }, message: "must be equal to one of the allowed values" };
        if (vErrors === null) {
          vErrors = [err9];
        } else {
          vErrors.push(err9);
        }
        errors++;
      }
    }
    if (data.id !== void 0) {
      let data1 = data.id;
      if (typeof data1 === "string") {
        if (!pattern4.test(data1)) {
          const err10 = { instancePath: instancePath + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
          if (vErrors === null) {
            vErrors = [err10];
          } else {
            vErrors.push(err10);
          }
          errors++;
        }
      } else {
        const err11 = { instancePath: instancePath + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err11];
        } else {
          vErrors.push(err11);
        }
        errors++;
      }
    }
    if (data.version !== void 0) {
      let data2 = data.version;
      if (typeof data2 === "string") {
        if (!pattern5.test(data2)) {
          const err12 = { instancePath: instancePath + "/version", schemaPath: "#/properties/version/pattern", keyword: "pattern", params: { pattern: "^[0-9]+\\.[0-9]+\\.[0-9]+$" }, message: 'must match pattern "^[0-9]+\\.[0-9]+\\.[0-9]+$"' };
          if (vErrors === null) {
            vErrors = [err12];
          } else {
            vErrors.push(err12);
          }
          errors++;
        }
      } else {
        const err13 = { instancePath: instancePath + "/version", schemaPath: "#/properties/version/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err13];
        } else {
          vErrors.push(err13);
        }
        errors++;
      }
    }
    if (data.title !== void 0) {
      let data3 = data.title;
      if (typeof data3 === "string") {
        if (func2(data3) < 1) {
          const err14 = { instancePath: instancePath + "/title", schemaPath: "#/properties/title/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err14];
          } else {
            vErrors.push(err14);
          }
          errors++;
        }
      } else {
        const err15 = { instancePath: instancePath + "/title", schemaPath: "#/properties/title/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err15];
        } else {
          vErrors.push(err15);
        }
        errors++;
      }
    }
    if (data.purpose !== void 0) {
      let data4 = data.purpose;
      if (typeof data4 === "string") {
        if (func2(data4) < 1) {
          const err16 = { instancePath: instancePath + "/purpose", schemaPath: "#/properties/purpose/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
          if (vErrors === null) {
            vErrors = [err16];
          } else {
            vErrors.push(err16);
          }
          errors++;
        }
      } else {
        const err17 = { instancePath: instancePath + "/purpose", schemaPath: "#/properties/purpose/type", keyword: "type", params: { type: "string" }, message: "must be string" };
        if (vErrors === null) {
          vErrors = [err17];
        } else {
          vErrors.push(err17);
        }
        errors++;
      }
    }
    if (data.phases !== void 0) {
      let data5 = data.phases;
      if (Array.isArray(data5)) {
        if (data5.length < 1) {
          const err18 = { instancePath: instancePath + "/phases", schemaPath: "#/properties/phases/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
          if (vErrors === null) {
            vErrors = [err18];
          } else {
            vErrors.push(err18);
          }
          errors++;
        }
        const len0 = data5.length;
        for (let i0 = 0; i0 < len0; i0++) {
          let data6 = data5[i0];
          if (data6 && typeof data6 == "object" && !Array.isArray(data6)) {
            if (data6.id === void 0) {
              const err19 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err19];
              } else {
                vErrors.push(err19);
              }
              errors++;
            }
            if (data6.name === void 0) {
              const err20 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
              if (vErrors === null) {
                vErrors = [err20];
              } else {
                vErrors.push(err20);
              }
              errors++;
            }
            if (data6.purpose === void 0) {
              const err21 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/required", keyword: "required", params: { missingProperty: "purpose" }, message: "must have required property 'purpose'" };
              if (vErrors === null) {
                vErrors = [err21];
              } else {
                vErrors.push(err21);
              }
              errors++;
            }
            if (data6.after === void 0) {
              const err22 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/required", keyword: "required", params: { missingProperty: "after" }, message: "must have required property 'after'" };
              if (vErrors === null) {
                vErrors = [err22];
              } else {
                vErrors.push(err22);
              }
              errors++;
            }
            if (data6.deliverables === void 0) {
              const err23 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/required", keyword: "required", params: { missingProperty: "deliverables" }, message: "must have required property 'deliverables'" };
              if (vErrors === null) {
                vErrors = [err23];
              } else {
                vErrors.push(err23);
              }
              errors++;
            }
            if (data6.acceptance === void 0) {
              const err24 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/required", keyword: "required", params: { missingProperty: "acceptance" }, message: "must have required property 'acceptance'" };
              if (vErrors === null) {
                vErrors = [err24];
              } else {
                vErrors.push(err24);
              }
              errors++;
            }
            for (const key1 in data6) {
              if (!func1.call(schema31.properties.phases.items.properties, key1)) {
                const err25 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key1 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err25];
                } else {
                  vErrors.push(err25);
                }
                errors++;
              }
            }
            if (data6.id !== void 0) {
              let data7 = data6.id;
              if (typeof data7 === "string") {
                if (!pattern4.test(data7)) {
                  const err26 = { instancePath: instancePath + "/phases/" + i0 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err26];
                  } else {
                    vErrors.push(err26);
                  }
                  errors++;
                }
              } else {
                const err27 = { instancePath: instancePath + "/phases/" + i0 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err27];
                } else {
                  vErrors.push(err27);
                }
                errors++;
              }
            }
            if (data6.name !== void 0) {
              let data8 = data6.name;
              if (typeof data8 === "string") {
                if (func2(data8) < 1) {
                  const err28 = { instancePath: instancePath + "/phases/" + i0 + "/name", schemaPath: "#/properties/phases/items/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err28];
                  } else {
                    vErrors.push(err28);
                  }
                  errors++;
                }
              } else {
                const err29 = { instancePath: instancePath + "/phases/" + i0 + "/name", schemaPath: "#/properties/phases/items/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err29];
                } else {
                  vErrors.push(err29);
                }
                errors++;
              }
            }
            if (data6.purpose !== void 0) {
              let data9 = data6.purpose;
              if (typeof data9 === "string") {
                if (func2(data9) < 1) {
                  const err30 = { instancePath: instancePath + "/phases/" + i0 + "/purpose", schemaPath: "#/properties/phases/items/properties/purpose/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err30];
                  } else {
                    vErrors.push(err30);
                  }
                  errors++;
                }
              } else {
                const err31 = { instancePath: instancePath + "/phases/" + i0 + "/purpose", schemaPath: "#/properties/phases/items/properties/purpose/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err31];
                } else {
                  vErrors.push(err31);
                }
                errors++;
              }
            }
            if (data6.after !== void 0) {
              let data10 = data6.after;
              if (Array.isArray(data10)) {
                const len1 = data10.length;
                for (let i1 = 0; i1 < len1; i1++) {
                  let data11 = data10[i1];
                  if (typeof data11 === "string") {
                    if (!pattern4.test(data11)) {
                      const err32 = { instancePath: instancePath + "/phases/" + i0 + "/after/" + i1, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err32];
                      } else {
                        vErrors.push(err32);
                      }
                      errors++;
                    }
                  } else {
                    const err33 = { instancePath: instancePath + "/phases/" + i0 + "/after/" + i1, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err33];
                    } else {
                      vErrors.push(err33);
                    }
                    errors++;
                  }
                }
              } else {
                const err34 = { instancePath: instancePath + "/phases/" + i0 + "/after", schemaPath: "#/properties/phases/items/properties/after/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err34];
                } else {
                  vErrors.push(err34);
                }
                errors++;
              }
            }
            if (data6.deliverables !== void 0) {
              let data12 = data6.deliverables;
              if (Array.isArray(data12)) {
                if (data12.length < 1) {
                  const err35 = { instancePath: instancePath + "/phases/" + i0 + "/deliverables", schemaPath: "#/properties/phases/items/properties/deliverables/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                  if (vErrors === null) {
                    vErrors = [err35];
                  } else {
                    vErrors.push(err35);
                  }
                  errors++;
                }
                const len2 = data12.length;
                for (let i2 = 0; i2 < len2; i2++) {
                  let data13 = data12[i2];
                  if (typeof data13 === "string") {
                    if (!pattern4.test(data13)) {
                      const err36 = { instancePath: instancePath + "/phases/" + i0 + "/deliverables/" + i2, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err36];
                      } else {
                        vErrors.push(err36);
                      }
                      errors++;
                    }
                  } else {
                    const err37 = { instancePath: instancePath + "/phases/" + i0 + "/deliverables/" + i2, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err37];
                    } else {
                      vErrors.push(err37);
                    }
                    errors++;
                  }
                }
              } else {
                const err38 = { instancePath: instancePath + "/phases/" + i0 + "/deliverables", schemaPath: "#/properties/phases/items/properties/deliverables/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err38];
                } else {
                  vErrors.push(err38);
                }
                errors++;
              }
            }
            if (data6.acceptance !== void 0) {
              let data14 = data6.acceptance;
              if (Array.isArray(data14)) {
                if (data14.length < 1) {
                  const err39 = { instancePath: instancePath + "/phases/" + i0 + "/acceptance", schemaPath: "#/properties/phases/items/properties/acceptance/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                  if (vErrors === null) {
                    vErrors = [err39];
                  } else {
                    vErrors.push(err39);
                  }
                  errors++;
                }
                const len3 = data14.length;
                for (let i3 = 0; i3 < len3; i3++) {
                  let data15 = data14[i3];
                  if (typeof data15 === "string") {
                    if (!pattern4.test(data15)) {
                      const err40 = { instancePath: instancePath + "/phases/" + i0 + "/acceptance/" + i3, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err40];
                      } else {
                        vErrors.push(err40);
                      }
                      errors++;
                    }
                  } else {
                    const err41 = { instancePath: instancePath + "/phases/" + i0 + "/acceptance/" + i3, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err41];
                    } else {
                      vErrors.push(err41);
                    }
                    errors++;
                  }
                }
              } else {
                const err42 = { instancePath: instancePath + "/phases/" + i0 + "/acceptance", schemaPath: "#/properties/phases/items/properties/acceptance/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err42];
                } else {
                  vErrors.push(err42);
                }
                errors++;
              }
            }
            if (data6.icon !== void 0) {
              let data16 = data6.icon;
              if (typeof data16 === "string") {
                if (!pattern10.test(data16)) {
                  const err43 = { instancePath: instancePath + "/phases/" + i0 + "/icon", schemaPath: "#/properties/phases/items/properties/icon/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9]*(-[a-z0-9]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9]*(-[a-z0-9]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err43];
                  } else {
                    vErrors.push(err43);
                  }
                  errors++;
                }
              } else {
                const err44 = { instancePath: instancePath + "/phases/" + i0 + "/icon", schemaPath: "#/properties/phases/items/properties/icon/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err44];
                } else {
                  vErrors.push(err44);
                }
                errors++;
              }
            }
            if (data6.per !== void 0) {
              let data17 = data6.per;
              if (data17 && typeof data17 == "object" && !Array.isArray(data17)) {
                if (data17.item === void 0) {
                  const err45 = { instancePath: instancePath + "/phases/" + i0 + "/per", schemaPath: "#/properties/phases/items/properties/per/required", keyword: "required", params: { missingProperty: "item" }, message: "must have required property 'item'" };
                  if (vErrors === null) {
                    vErrors = [err45];
                  } else {
                    vErrors.push(err45);
                  }
                  errors++;
                }
                if (data17.from === void 0) {
                  const err46 = { instancePath: instancePath + "/phases/" + i0 + "/per", schemaPath: "#/properties/phases/items/properties/per/required", keyword: "required", params: { missingProperty: "from" }, message: "must have required property 'from'" };
                  if (vErrors === null) {
                    vErrors = [err46];
                  } else {
                    vErrors.push(err46);
                  }
                  errors++;
                }
                for (const key2 in data17) {
                  if (!(key2 === "item" || key2 === "from")) {
                    const err47 = { instancePath: instancePath + "/phases/" + i0 + "/per", schemaPath: "#/properties/phases/items/properties/per/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key2 }, message: "must NOT have additional properties" };
                    if (vErrors === null) {
                      vErrors = [err47];
                    } else {
                      vErrors.push(err47);
                    }
                    errors++;
                  }
                }
                if (data17.item !== void 0) {
                  let data18 = data17.item;
                  if (typeof data18 === "string") {
                    if (!pattern4.test(data18)) {
                      const err48 = { instancePath: instancePath + "/phases/" + i0 + "/per/item", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err48];
                      } else {
                        vErrors.push(err48);
                      }
                      errors++;
                    }
                  } else {
                    const err49 = { instancePath: instancePath + "/phases/" + i0 + "/per/item", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err49];
                    } else {
                      vErrors.push(err49);
                    }
                    errors++;
                  }
                }
                if (data17.from !== void 0) {
                  let data19 = data17.from;
                  if (typeof data19 === "string") {
                    if (!pattern4.test(data19)) {
                      const err50 = { instancePath: instancePath + "/phases/" + i0 + "/per/from", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err50];
                      } else {
                        vErrors.push(err50);
                      }
                      errors++;
                    }
                  } else {
                    const err51 = { instancePath: instancePath + "/phases/" + i0 + "/per/from", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err51];
                    } else {
                      vErrors.push(err51);
                    }
                    errors++;
                  }
                }
              } else {
                const err52 = { instancePath: instancePath + "/phases/" + i0 + "/per", schemaPath: "#/properties/phases/items/properties/per/type", keyword: "type", params: { type: "object" }, message: "must be object" };
                if (vErrors === null) {
                  vErrors = [err52];
                } else {
                  vErrors.push(err52);
                }
                errors++;
              }
            }
            if (data6.work !== void 0) {
              let data20 = data6.work;
              if (typeof data20 !== "string") {
                const err53 = { instancePath: instancePath + "/phases/" + i0 + "/work", schemaPath: "#/properties/phases/items/properties/work/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err53];
                } else {
                  vErrors.push(err53);
                }
                errors++;
              }
              if (!(data20 === "host" || data20 === "external")) {
                const err54 = { instancePath: instancePath + "/phases/" + i0 + "/work", schemaPath: "#/properties/phases/items/properties/work/enum", keyword: "enum", params: { allowedValues: schema31.properties.phases.items.properties.work.enum }, message: "must be equal to one of the allowed values" };
                if (vErrors === null) {
                  vErrors = [err54];
                } else {
                  vErrors.push(err54);
                }
                errors++;
              }
            }
          } else {
            const err55 = { instancePath: instancePath + "/phases/" + i0, schemaPath: "#/properties/phases/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err55];
            } else {
              vErrors.push(err55);
            }
            errors++;
          }
        }
      } else {
        const err56 = { instancePath: instancePath + "/phases", schemaPath: "#/properties/phases/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err56];
        } else {
          vErrors.push(err56);
        }
        errors++;
      }
    }
    if (data.sections !== void 0) {
      let data21 = data.sections;
      if (Array.isArray(data21)) {
        const len4 = data21.length;
        for (let i4 = 0; i4 < len4; i4++) {
          let data22 = data21[i4];
          if (data22 && typeof data22 == "object" && !Array.isArray(data22)) {
            if (data22.id === void 0) {
              const err57 = { instancePath: instancePath + "/sections/" + i4, schemaPath: "#/properties/sections/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err57];
              } else {
                vErrors.push(err57);
              }
              errors++;
            }
            if (data22.name === void 0) {
              const err58 = { instancePath: instancePath + "/sections/" + i4, schemaPath: "#/properties/sections/items/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
              if (vErrors === null) {
                vErrors = [err58];
              } else {
                vErrors.push(err58);
              }
              errors++;
            }
            if (data22.phases === void 0) {
              const err59 = { instancePath: instancePath + "/sections/" + i4, schemaPath: "#/properties/sections/items/required", keyword: "required", params: { missingProperty: "phases" }, message: "must have required property 'phases'" };
              if (vErrors === null) {
                vErrors = [err59];
              } else {
                vErrors.push(err59);
              }
              errors++;
            }
            for (const key3 in data22) {
              if (!(key3 === "id" || key3 === "name" || key3 === "phases" || key3 === "icon")) {
                const err60 = { instancePath: instancePath + "/sections/" + i4, schemaPath: "#/properties/sections/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key3 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err60];
                } else {
                  vErrors.push(err60);
                }
                errors++;
              }
            }
            if (data22.id !== void 0) {
              let data23 = data22.id;
              if (typeof data23 === "string") {
                if (!pattern4.test(data23)) {
                  const err61 = { instancePath: instancePath + "/sections/" + i4 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err61];
                  } else {
                    vErrors.push(err61);
                  }
                  errors++;
                }
              } else {
                const err62 = { instancePath: instancePath + "/sections/" + i4 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err62];
                } else {
                  vErrors.push(err62);
                }
                errors++;
              }
            }
            if (data22.name !== void 0) {
              let data24 = data22.name;
              if (typeof data24 === "string") {
                if (func2(data24) < 1) {
                  const err63 = { instancePath: instancePath + "/sections/" + i4 + "/name", schemaPath: "#/properties/sections/items/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err63];
                  } else {
                    vErrors.push(err63);
                  }
                  errors++;
                }
              } else {
                const err64 = { instancePath: instancePath + "/sections/" + i4 + "/name", schemaPath: "#/properties/sections/items/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err64];
                } else {
                  vErrors.push(err64);
                }
                errors++;
              }
            }
            if (data22.phases !== void 0) {
              let data25 = data22.phases;
              if (Array.isArray(data25)) {
                if (data25.length < 1) {
                  const err65 = { instancePath: instancePath + "/sections/" + i4 + "/phases", schemaPath: "#/properties/sections/items/properties/phases/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                  if (vErrors === null) {
                    vErrors = [err65];
                  } else {
                    vErrors.push(err65);
                  }
                  errors++;
                }
                const len5 = data25.length;
                for (let i5 = 0; i5 < len5; i5++) {
                  let data26 = data25[i5];
                  if (typeof data26 === "string") {
                    if (!pattern4.test(data26)) {
                      const err66 = { instancePath: instancePath + "/sections/" + i4 + "/phases/" + i5, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err66];
                      } else {
                        vErrors.push(err66);
                      }
                      errors++;
                    }
                  } else {
                    const err67 = { instancePath: instancePath + "/sections/" + i4 + "/phases/" + i5, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err67];
                    } else {
                      vErrors.push(err67);
                    }
                    errors++;
                  }
                }
              } else {
                const err68 = { instancePath: instancePath + "/sections/" + i4 + "/phases", schemaPath: "#/properties/sections/items/properties/phases/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err68];
                } else {
                  vErrors.push(err68);
                }
                errors++;
              }
            }
            if (data22.icon !== void 0) {
              let data27 = data22.icon;
              if (typeof data27 === "string") {
                if (!pattern10.test(data27)) {
                  const err69 = { instancePath: instancePath + "/sections/" + i4 + "/icon", schemaPath: "#/properties/sections/items/properties/icon/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9]*(-[a-z0-9]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9]*(-[a-z0-9]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err69];
                  } else {
                    vErrors.push(err69);
                  }
                  errors++;
                }
              } else {
                const err70 = { instancePath: instancePath + "/sections/" + i4 + "/icon", schemaPath: "#/properties/sections/items/properties/icon/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err70];
                } else {
                  vErrors.push(err70);
                }
                errors++;
              }
            }
          } else {
            const err71 = { instancePath: instancePath + "/sections/" + i4, schemaPath: "#/properties/sections/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err71];
            } else {
              vErrors.push(err71);
            }
            errors++;
          }
        }
      } else {
        const err72 = { instancePath: instancePath + "/sections", schemaPath: "#/properties/sections/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err72];
        } else {
          vErrors.push(err72);
        }
        errors++;
      }
    }
    if (data.deliverables !== void 0) {
      let data28 = data.deliverables;
      if (Array.isArray(data28)) {
        const len6 = data28.length;
        for (let i6 = 0; i6 < len6; i6++) {
          let data29 = data28[i6];
          if (data29 && typeof data29 == "object" && !Array.isArray(data29)) {
            if (data29.id === void 0) {
              const err73 = { instancePath: instancePath + "/deliverables/" + i6, schemaPath: "#/properties/deliverables/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err73];
              } else {
                vErrors.push(err73);
              }
              errors++;
            }
            if (data29.name === void 0) {
              const err74 = { instancePath: instancePath + "/deliverables/" + i6, schemaPath: "#/properties/deliverables/items/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
              if (vErrors === null) {
                vErrors = [err74];
              } else {
                vErrors.push(err74);
              }
              errors++;
            }
            if (data29.form === void 0) {
              const err75 = { instancePath: instancePath + "/deliverables/" + i6, schemaPath: "#/properties/deliverables/items/required", keyword: "required", params: { missingProperty: "form" }, message: "must have required property 'form'" };
              if (vErrors === null) {
                vErrors = [err75];
              } else {
                vErrors.push(err75);
              }
              errors++;
            }
            if (data29.outline === void 0) {
              const err76 = { instancePath: instancePath + "/deliverables/" + i6, schemaPath: "#/properties/deliverables/items/required", keyword: "required", params: { missingProperty: "outline" }, message: "must have required property 'outline'" };
              if (vErrors === null) {
                vErrors = [err76];
              } else {
                vErrors.push(err76);
              }
              errors++;
            }
            for (const key4 in data29) {
              if (!(key4 === "id" || key4 === "name" || key4 === "form" || key4 === "outline" || key4 === "uses" || key4 === "view")) {
                const err77 = { instancePath: instancePath + "/deliverables/" + i6, schemaPath: "#/properties/deliverables/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key4 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err77];
                } else {
                  vErrors.push(err77);
                }
                errors++;
              }
            }
            if (data29.id !== void 0) {
              let data30 = data29.id;
              if (typeof data30 === "string") {
                if (!pattern4.test(data30)) {
                  const err78 = { instancePath: instancePath + "/deliverables/" + i6 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err78];
                  } else {
                    vErrors.push(err78);
                  }
                  errors++;
                }
              } else {
                const err79 = { instancePath: instancePath + "/deliverables/" + i6 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err79];
                } else {
                  vErrors.push(err79);
                }
                errors++;
              }
            }
            if (data29.name !== void 0) {
              let data31 = data29.name;
              if (typeof data31 === "string") {
                if (func2(data31) < 1) {
                  const err80 = { instancePath: instancePath + "/deliverables/" + i6 + "/name", schemaPath: "#/properties/deliverables/items/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err80];
                  } else {
                    vErrors.push(err80);
                  }
                  errors++;
                }
              } else {
                const err81 = { instancePath: instancePath + "/deliverables/" + i6 + "/name", schemaPath: "#/properties/deliverables/items/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err81];
                } else {
                  vErrors.push(err81);
                }
                errors++;
              }
            }
            if (data29.form !== void 0) {
              let data32 = data29.form;
              if (typeof data32 === "string") {
                if (func2(data32) < 1) {
                  const err82 = { instancePath: instancePath + "/deliverables/" + i6 + "/form", schemaPath: "#/properties/deliverables/items/properties/form/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err82];
                  } else {
                    vErrors.push(err82);
                  }
                  errors++;
                }
              } else {
                const err83 = { instancePath: instancePath + "/deliverables/" + i6 + "/form", schemaPath: "#/properties/deliverables/items/properties/form/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err83];
                } else {
                  vErrors.push(err83);
                }
                errors++;
              }
            }
            if (data29.outline !== void 0) {
              let data33 = data29.outline;
              if (Array.isArray(data33)) {
                if (data33.length < 1) {
                  const err84 = { instancePath: instancePath + "/deliverables/" + i6 + "/outline", schemaPath: "#/properties/deliverables/items/properties/outline/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                  if (vErrors === null) {
                    vErrors = [err84];
                  } else {
                    vErrors.push(err84);
                  }
                  errors++;
                }
                const len7 = data33.length;
                for (let i7 = 0; i7 < len7; i7++) {
                  if (!validate21(data33[i7], { instancePath: instancePath + "/deliverables/" + i6 + "/outline/" + i7, parentData: data33, parentDataProperty: i7, rootData, dynamicAnchors })) {
                    vErrors = vErrors === null ? validate21.errors : vErrors.concat(validate21.errors);
                    errors = vErrors.length;
                  }
                }
              } else {
                const err85 = { instancePath: instancePath + "/deliverables/" + i6 + "/outline", schemaPath: "#/properties/deliverables/items/properties/outline/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err85];
                } else {
                  vErrors.push(err85);
                }
                errors++;
              }
            }
            if (data29.uses !== void 0) {
              let data35 = data29.uses;
              if (Array.isArray(data35)) {
                const len8 = data35.length;
                for (let i8 = 0; i8 < len8; i8++) {
                  let data36 = data35[i8];
                  if (typeof data36 === "string") {
                    if (!pattern4.test(data36)) {
                      const err86 = { instancePath: instancePath + "/deliverables/" + i6 + "/uses/" + i8, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err86];
                      } else {
                        vErrors.push(err86);
                      }
                      errors++;
                    }
                  } else {
                    const err87 = { instancePath: instancePath + "/deliverables/" + i6 + "/uses/" + i8, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err87];
                    } else {
                      vErrors.push(err87);
                    }
                    errors++;
                  }
                }
              } else {
                const err88 = { instancePath: instancePath + "/deliverables/" + i6 + "/uses", schemaPath: "#/properties/deliverables/items/properties/uses/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err88];
                } else {
                  vErrors.push(err88);
                }
                errors++;
              }
            }
            if (data29.view !== void 0) {
              if (!validate23(data29.view, { instancePath: instancePath + "/deliverables/" + i6 + "/view", parentData: data29, parentDataProperty: "view", rootData, dynamicAnchors })) {
                vErrors = vErrors === null ? validate23.errors : vErrors.concat(validate23.errors);
                errors = vErrors.length;
              }
            }
          } else {
            const err89 = { instancePath: instancePath + "/deliverables/" + i6, schemaPath: "#/properties/deliverables/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err89];
            } else {
              vErrors.push(err89);
            }
            errors++;
          }
        }
      } else {
        const err90 = { instancePath: instancePath + "/deliverables", schemaPath: "#/properties/deliverables/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err90];
        } else {
          vErrors.push(err90);
        }
        errors++;
      }
    }
    if (data.items !== void 0) {
      let data38 = data.items;
      if (Array.isArray(data38)) {
        const len9 = data38.length;
        for (let i9 = 0; i9 < len9; i9++) {
          let data39 = data38[i9];
          if (data39 && typeof data39 == "object" && !Array.isArray(data39)) {
            if (data39.id === void 0) {
              const err91 = { instancePath: instancePath + "/items/" + i9, schemaPath: "#/properties/items/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err91];
              } else {
                vErrors.push(err91);
              }
              errors++;
            }
            if (data39.name === void 0) {
              const err92 = { instancePath: instancePath + "/items/" + i9, schemaPath: "#/properties/items/items/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
              if (vErrors === null) {
                vErrors = [err92];
              } else {
                vErrors.push(err92);
              }
              errors++;
            }
            if (data39.idForm === void 0) {
              const err93 = { instancePath: instancePath + "/items/" + i9, schemaPath: "#/properties/items/items/required", keyword: "required", params: { missingProperty: "idForm" }, message: "must have required property 'idForm'" };
              if (vErrors === null) {
                vErrors = [err93];
              } else {
                vErrors.push(err93);
              }
              errors++;
            }
            for (const key5 in data39) {
              if (!(key5 === "id" || key5 === "name" || key5 === "idForm" || key5 === "parent" || key5 === "work")) {
                const err94 = { instancePath: instancePath + "/items/" + i9, schemaPath: "#/properties/items/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key5 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err94];
                } else {
                  vErrors.push(err94);
                }
                errors++;
              }
            }
            if (data39.id !== void 0) {
              let data40 = data39.id;
              if (typeof data40 === "string") {
                if (!pattern4.test(data40)) {
                  const err95 = { instancePath: instancePath + "/items/" + i9 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err95];
                  } else {
                    vErrors.push(err95);
                  }
                  errors++;
                }
              } else {
                const err96 = { instancePath: instancePath + "/items/" + i9 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err96];
                } else {
                  vErrors.push(err96);
                }
                errors++;
              }
            }
            if (data39.name !== void 0) {
              let data41 = data39.name;
              if (typeof data41 === "string") {
                if (func2(data41) < 1) {
                  const err97 = { instancePath: instancePath + "/items/" + i9 + "/name", schemaPath: "#/properties/items/items/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err97];
                  } else {
                    vErrors.push(err97);
                  }
                  errors++;
                }
              } else {
                const err98 = { instancePath: instancePath + "/items/" + i9 + "/name", schemaPath: "#/properties/items/items/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err98];
                } else {
                  vErrors.push(err98);
                }
                errors++;
              }
            }
            if (data39.idForm !== void 0) {
              if (typeof data39.idForm !== "string") {
                const err99 = { instancePath: instancePath + "/items/" + i9 + "/idForm", schemaPath: "#/properties/items/items/properties/idForm/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err99];
                } else {
                  vErrors.push(err99);
                }
                errors++;
              }
            }
            if (data39.parent !== void 0) {
              let data43 = data39.parent;
              if (typeof data43 === "string") {
                if (!pattern4.test(data43)) {
                  const err100 = { instancePath: instancePath + "/items/" + i9 + "/parent", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err100];
                  } else {
                    vErrors.push(err100);
                  }
                  errors++;
                }
              } else {
                const err101 = { instancePath: instancePath + "/items/" + i9 + "/parent", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err101];
                } else {
                  vErrors.push(err101);
                }
                errors++;
              }
            }
            if (data39.work !== void 0) {
              let data44 = data39.work;
              if (data44 && typeof data44 == "object" && !Array.isArray(data44)) {
                if (Object.keys(data44).length < 1) {
                  const err102 = { instancePath: instancePath + "/items/" + i9 + "/work", schemaPath: "#/properties/items/items/properties/work/minProperties", keyword: "minProperties", params: { limit: 1 }, message: "must NOT have fewer than 1 properties" };
                  if (vErrors === null) {
                    vErrors = [err102];
                  } else {
                    vErrors.push(err102);
                  }
                  errors++;
                }
                for (const key6 in data44) {
                  if (!(key6 === "needs" || key6 === "mergeAfter" || key6 === "decisions" || key6 === "scope" || key6 === "reads" || key6 === "shared" || key6 === "stream")) {
                    const err103 = { instancePath: instancePath + "/items/" + i9 + "/work", schemaPath: "#/properties/items/items/properties/work/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key6 }, message: "must NOT have additional properties" };
                    if (vErrors === null) {
                      vErrors = [err103];
                    } else {
                      vErrors.push(err103);
                    }
                    errors++;
                  }
                }
                if (data44.needs !== void 0) {
                  let data45 = data44.needs;
                  if (typeof data45 === "string") {
                    if (func2(data45) < 1) {
                      const err104 = { instancePath: instancePath + "/items/" + i9 + "/work/needs", schemaPath: "#/properties/items/items/properties/work/properties/needs/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err104];
                      } else {
                        vErrors.push(err104);
                      }
                      errors++;
                    }
                  } else {
                    const err105 = { instancePath: instancePath + "/items/" + i9 + "/work/needs", schemaPath: "#/properties/items/items/properties/work/properties/needs/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err105];
                    } else {
                      vErrors.push(err105);
                    }
                    errors++;
                  }
                }
                if (data44.mergeAfter !== void 0) {
                  let data46 = data44.mergeAfter;
                  if (typeof data46 === "string") {
                    if (func2(data46) < 1) {
                      const err106 = { instancePath: instancePath + "/items/" + i9 + "/work/mergeAfter", schemaPath: "#/properties/items/items/properties/work/properties/mergeAfter/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err106];
                      } else {
                        vErrors.push(err106);
                      }
                      errors++;
                    }
                  } else {
                    const err107 = { instancePath: instancePath + "/items/" + i9 + "/work/mergeAfter", schemaPath: "#/properties/items/items/properties/work/properties/mergeAfter/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err107];
                    } else {
                      vErrors.push(err107);
                    }
                    errors++;
                  }
                }
                if (data44.decisions !== void 0) {
                  let data47 = data44.decisions;
                  if (typeof data47 === "string") {
                    if (func2(data47) < 1) {
                      const err108 = { instancePath: instancePath + "/items/" + i9 + "/work/decisions", schemaPath: "#/properties/items/items/properties/work/properties/decisions/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err108];
                      } else {
                        vErrors.push(err108);
                      }
                      errors++;
                    }
                  } else {
                    const err109 = { instancePath: instancePath + "/items/" + i9 + "/work/decisions", schemaPath: "#/properties/items/items/properties/work/properties/decisions/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err109];
                    } else {
                      vErrors.push(err109);
                    }
                    errors++;
                  }
                }
                if (data44.scope !== void 0) {
                  let data48 = data44.scope;
                  if (typeof data48 === "string") {
                    if (func2(data48) < 1) {
                      const err110 = { instancePath: instancePath + "/items/" + i9 + "/work/scope", schemaPath: "#/properties/items/items/properties/work/properties/scope/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err110];
                      } else {
                        vErrors.push(err110);
                      }
                      errors++;
                    }
                  } else {
                    const err111 = { instancePath: instancePath + "/items/" + i9 + "/work/scope", schemaPath: "#/properties/items/items/properties/work/properties/scope/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err111];
                    } else {
                      vErrors.push(err111);
                    }
                    errors++;
                  }
                }
                if (data44.reads !== void 0) {
                  let data49 = data44.reads;
                  if (typeof data49 === "string") {
                    if (func2(data49) < 1) {
                      const err112 = { instancePath: instancePath + "/items/" + i9 + "/work/reads", schemaPath: "#/properties/items/items/properties/work/properties/reads/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err112];
                      } else {
                        vErrors.push(err112);
                      }
                      errors++;
                    }
                  } else {
                    const err113 = { instancePath: instancePath + "/items/" + i9 + "/work/reads", schemaPath: "#/properties/items/items/properties/work/properties/reads/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err113];
                    } else {
                      vErrors.push(err113);
                    }
                    errors++;
                  }
                }
                if (data44.shared !== void 0) {
                  let data50 = data44.shared;
                  if (typeof data50 === "string") {
                    if (func2(data50) < 1) {
                      const err114 = { instancePath: instancePath + "/items/" + i9 + "/work/shared", schemaPath: "#/properties/items/items/properties/work/properties/shared/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err114];
                      } else {
                        vErrors.push(err114);
                      }
                      errors++;
                    }
                  } else {
                    const err115 = { instancePath: instancePath + "/items/" + i9 + "/work/shared", schemaPath: "#/properties/items/items/properties/work/properties/shared/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err115];
                    } else {
                      vErrors.push(err115);
                    }
                    errors++;
                  }
                }
                if (data44.stream !== void 0) {
                  let data51 = data44.stream;
                  if (typeof data51 === "string") {
                    if (func2(data51) < 1) {
                      const err116 = { instancePath: instancePath + "/items/" + i9 + "/work/stream", schemaPath: "#/properties/items/items/properties/work/properties/stream/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                      if (vErrors === null) {
                        vErrors = [err116];
                      } else {
                        vErrors.push(err116);
                      }
                      errors++;
                    }
                  } else {
                    const err117 = { instancePath: instancePath + "/items/" + i9 + "/work/stream", schemaPath: "#/properties/items/items/properties/work/properties/stream/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err117];
                    } else {
                      vErrors.push(err117);
                    }
                    errors++;
                  }
                }
              } else {
                const err118 = { instancePath: instancePath + "/items/" + i9 + "/work", schemaPath: "#/properties/items/items/properties/work/type", keyword: "type", params: { type: "object" }, message: "must be object" };
                if (vErrors === null) {
                  vErrors = [err118];
                } else {
                  vErrors.push(err118);
                }
                errors++;
              }
            }
          } else {
            const err119 = { instancePath: instancePath + "/items/" + i9, schemaPath: "#/properties/items/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err119];
            } else {
              vErrors.push(err119);
            }
            errors++;
          }
        }
      } else {
        const err120 = { instancePath: instancePath + "/items", schemaPath: "#/properties/items/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err120];
        } else {
          vErrors.push(err120);
        }
        errors++;
      }
    }
    if (data.rules !== void 0) {
      let data52 = data.rules;
      if (Array.isArray(data52)) {
        const len10 = data52.length;
        for (let i10 = 0; i10 < len10; i10++) {
          let data53 = data52[i10];
          if (data53 && typeof data53 == "object" && !Array.isArray(data53)) {
            if (data53.id === void 0) {
              const err121 = { instancePath: instancePath + "/rules/" + i10, schemaPath: "#/properties/rules/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err121];
              } else {
                vErrors.push(err121);
              }
              errors++;
            }
            if (data53.type === void 0) {
              const err122 = { instancePath: instancePath + "/rules/" + i10, schemaPath: "#/properties/rules/items/required", keyword: "required", params: { missingProperty: "type" }, message: "must have required property 'type'" };
              if (vErrors === null) {
                vErrors = [err122];
              } else {
                vErrors.push(err122);
              }
              errors++;
            }
            for (const key7 in data53) {
              if (!(key7 === "id" || key7 === "type" || key7 === "from" || key7 === "to" || key7 === "min" || key7 === "of" || key7 === "by" || key7 === "exempt")) {
                const err123 = { instancePath: instancePath + "/rules/" + i10, schemaPath: "#/properties/rules/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key7 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err123];
                } else {
                  vErrors.push(err123);
                }
                errors++;
              }
            }
            if (data53.id !== void 0) {
              let data54 = data53.id;
              if (typeof data54 === "string") {
                if (!pattern4.test(data54)) {
                  const err124 = { instancePath: instancePath + "/rules/" + i10 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err124];
                  } else {
                    vErrors.push(err124);
                  }
                  errors++;
                }
              } else {
                const err125 = { instancePath: instancePath + "/rules/" + i10 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err125];
                } else {
                  vErrors.push(err125);
                }
                errors++;
              }
            }
            if (data53.type !== void 0) {
              let data55 = data53.type;
              if (!(data55 === "cites" || data55 === "covered")) {
                const err126 = { instancePath: instancePath + "/rules/" + i10 + "/type", schemaPath: "#/properties/rules/items/properties/type/enum", keyword: "enum", params: { allowedValues: schema31.properties.rules.items.properties.type.enum }, message: "must be equal to one of the allowed values" };
                if (vErrors === null) {
                  vErrors = [err126];
                } else {
                  vErrors.push(err126);
                }
                errors++;
              }
            }
            if (data53.from !== void 0) {
              let data56 = data53.from;
              if (typeof data56 === "string") {
                if (!pattern4.test(data56)) {
                  const err127 = { instancePath: instancePath + "/rules/" + i10 + "/from", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err127];
                  } else {
                    vErrors.push(err127);
                  }
                  errors++;
                }
              } else {
                const err128 = { instancePath: instancePath + "/rules/" + i10 + "/from", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err128];
                } else {
                  vErrors.push(err128);
                }
                errors++;
              }
            }
            if (data53.to !== void 0) {
              let data57 = data53.to;
              if (Array.isArray(data57)) {
                const len11 = data57.length;
                for (let i11 = 0; i11 < len11; i11++) {
                  let data58 = data57[i11];
                  if (typeof data58 === "string") {
                    if (!pattern4.test(data58)) {
                      const err129 = { instancePath: instancePath + "/rules/" + i10 + "/to/" + i11, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err129];
                      } else {
                        vErrors.push(err129);
                      }
                      errors++;
                    }
                  } else {
                    const err130 = { instancePath: instancePath + "/rules/" + i10 + "/to/" + i11, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err130];
                    } else {
                      vErrors.push(err130);
                    }
                    errors++;
                  }
                }
              } else {
                const err131 = { instancePath: instancePath + "/rules/" + i10 + "/to", schemaPath: "#/properties/rules/items/properties/to/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err131];
                } else {
                  vErrors.push(err131);
                }
                errors++;
              }
            }
            if (data53.min !== void 0) {
              let data59 = data53.min;
              if (!(typeof data59 == "number" && (!(data59 % 1) && !isNaN(data59)))) {
                const err132 = { instancePath: instancePath + "/rules/" + i10 + "/min", schemaPath: "#/properties/rules/items/properties/min/type", keyword: "type", params: { type: "integer" }, message: "must be integer" };
                if (vErrors === null) {
                  vErrors = [err132];
                } else {
                  vErrors.push(err132);
                }
                errors++;
              }
              if (typeof data59 == "number") {
                if (data59 < 0 || isNaN(data59)) {
                  const err133 = { instancePath: instancePath + "/rules/" + i10 + "/min", schemaPath: "#/properties/rules/items/properties/min/minimum", keyword: "minimum", params: { comparison: ">=", limit: 0 }, message: "must be >= 0" };
                  if (vErrors === null) {
                    vErrors = [err133];
                  } else {
                    vErrors.push(err133);
                  }
                  errors++;
                }
              }
            }
            if (data53.of !== void 0) {
              let data60 = data53.of;
              if (typeof data60 === "string") {
                if (!pattern4.test(data60)) {
                  const err134 = { instancePath: instancePath + "/rules/" + i10 + "/of", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err134];
                  } else {
                    vErrors.push(err134);
                  }
                  errors++;
                }
              } else {
                const err135 = { instancePath: instancePath + "/rules/" + i10 + "/of", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err135];
                } else {
                  vErrors.push(err135);
                }
                errors++;
              }
            }
            if (data53.by !== void 0) {
              let data61 = data53.by;
              if (Array.isArray(data61)) {
                const len12 = data61.length;
                for (let i12 = 0; i12 < len12; i12++) {
                  let data62 = data61[i12];
                  if (typeof data62 === "string") {
                    if (!pattern4.test(data62)) {
                      const err136 = { instancePath: instancePath + "/rules/" + i10 + "/by/" + i12, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err136];
                      } else {
                        vErrors.push(err136);
                      }
                      errors++;
                    }
                  } else {
                    const err137 = { instancePath: instancePath + "/rules/" + i10 + "/by/" + i12, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err137];
                    } else {
                      vErrors.push(err137);
                    }
                    errors++;
                  }
                }
              } else {
                const err138 = { instancePath: instancePath + "/rules/" + i10 + "/by", schemaPath: "#/properties/rules/items/properties/by/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err138];
                } else {
                  vErrors.push(err138);
                }
                errors++;
              }
            }
            if (data53.exempt !== void 0) {
              if (true !== data53.exempt) {
                const err139 = { instancePath: instancePath + "/rules/" + i10 + "/exempt", schemaPath: "#/properties/rules/items/properties/exempt/const", keyword: "const", params: { allowedValue: true }, message: "must be equal to constant" };
                if (vErrors === null) {
                  vErrors = [err139];
                } else {
                  vErrors.push(err139);
                }
                errors++;
              }
            }
          } else {
            const err140 = { instancePath: instancePath + "/rules/" + i10, schemaPath: "#/properties/rules/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err140];
            } else {
              vErrors.push(err140);
            }
            errors++;
          }
        }
      } else {
        const err141 = { instancePath: instancePath + "/rules", schemaPath: "#/properties/rules/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err141];
        } else {
          vErrors.push(err141);
        }
        errors++;
      }
    }
    if (data.strictCites !== void 0) {
      if (true !== data.strictCites) {
        const err142 = { instancePath: instancePath + "/strictCites", schemaPath: "#/properties/strictCites/const", keyword: "const", params: { allowedValue: true }, message: "must be equal to constant" };
        if (vErrors === null) {
          vErrors = [err142];
        } else {
          vErrors.push(err142);
        }
        errors++;
      }
    }
    if (data.roles !== void 0) {
      let data65 = data.roles;
      if (Array.isArray(data65)) {
        const len13 = data65.length;
        for (let i13 = 0; i13 < len13; i13++) {
          let data66 = data65[i13];
          if (data66 && typeof data66 == "object" && !Array.isArray(data66)) {
            if (data66.id === void 0) {
              const err143 = { instancePath: instancePath + "/roles/" + i13, schemaPath: "#/properties/roles/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err143];
              } else {
                vErrors.push(err143);
              }
              errors++;
            }
            if (data66.name === void 0) {
              const err144 = { instancePath: instancePath + "/roles/" + i13, schemaPath: "#/properties/roles/items/required", keyword: "required", params: { missingProperty: "name" }, message: "must have required property 'name'" };
              if (vErrors === null) {
                vErrors = [err144];
              } else {
                vErrors.push(err144);
              }
              errors++;
            }
            for (const key8 in data66) {
              if (!(key8 === "id" || key8 === "name" || key8 === "text")) {
                const err145 = { instancePath: instancePath + "/roles/" + i13, schemaPath: "#/properties/roles/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key8 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err145];
                } else {
                  vErrors.push(err145);
                }
                errors++;
              }
            }
            if (data66.id !== void 0) {
              let data67 = data66.id;
              if (typeof data67 === "string") {
                if (!pattern4.test(data67)) {
                  const err146 = { instancePath: instancePath + "/roles/" + i13 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err146];
                  } else {
                    vErrors.push(err146);
                  }
                  errors++;
                }
              } else {
                const err147 = { instancePath: instancePath + "/roles/" + i13 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err147];
                } else {
                  vErrors.push(err147);
                }
                errors++;
              }
            }
            if (data66.name !== void 0) {
              let data68 = data66.name;
              if (typeof data68 === "string") {
                if (func2(data68) < 1) {
                  const err148 = { instancePath: instancePath + "/roles/" + i13 + "/name", schemaPath: "#/properties/roles/items/properties/name/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err148];
                  } else {
                    vErrors.push(err148);
                  }
                  errors++;
                }
              } else {
                const err149 = { instancePath: instancePath + "/roles/" + i13 + "/name", schemaPath: "#/properties/roles/items/properties/name/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err149];
                } else {
                  vErrors.push(err149);
                }
                errors++;
              }
            }
            if (data66.text !== void 0) {
              let data69 = data66.text;
              if (typeof data69 === "string") {
                if (func2(data69) < 1) {
                  const err150 = { instancePath: instancePath + "/roles/" + i13 + "/text", schemaPath: "#/properties/roles/items/properties/text/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err150];
                  } else {
                    vErrors.push(err150);
                  }
                  errors++;
                }
              } else {
                const err151 = { instancePath: instancePath + "/roles/" + i13 + "/text", schemaPath: "#/properties/roles/items/properties/text/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err151];
                } else {
                  vErrors.push(err151);
                }
                errors++;
              }
            }
          } else {
            const err152 = { instancePath: instancePath + "/roles/" + i13, schemaPath: "#/properties/roles/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err152];
            } else {
              vErrors.push(err152);
            }
            errors++;
          }
        }
      } else {
        const err153 = { instancePath: instancePath + "/roles", schemaPath: "#/properties/roles/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err153];
        } else {
          vErrors.push(err153);
        }
        errors++;
      }
    }
    if (data.acceptance !== void 0) {
      let data70 = data.acceptance;
      if (Array.isArray(data70)) {
        const len14 = data70.length;
        for (let i14 = 0; i14 < len14; i14++) {
          let data71 = data70[i14];
          if (data71 && typeof data71 == "object" && !Array.isArray(data71)) {
            if (data71.id === void 0) {
              const err154 = { instancePath: instancePath + "/acceptance/" + i14, schemaPath: "#/properties/acceptance/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err154];
              } else {
                vErrors.push(err154);
              }
              errors++;
            }
            if (data71.text === void 0) {
              const err155 = { instancePath: instancePath + "/acceptance/" + i14, schemaPath: "#/properties/acceptance/items/required", keyword: "required", params: { missingProperty: "text" }, message: "must have required property 'text'" };
              if (vErrors === null) {
                vErrors = [err155];
              } else {
                vErrors.push(err155);
              }
              errors++;
            }
            if (data71.checkedBy === void 0) {
              const err156 = { instancePath: instancePath + "/acceptance/" + i14, schemaPath: "#/properties/acceptance/items/required", keyword: "required", params: { missingProperty: "checkedBy" }, message: "must have required property 'checkedBy'" };
              if (vErrors === null) {
                vErrors = [err156];
              } else {
                vErrors.push(err156);
              }
              errors++;
            }
            if (data71.target === void 0) {
              const err157 = { instancePath: instancePath + "/acceptance/" + i14, schemaPath: "#/properties/acceptance/items/required", keyword: "required", params: { missingProperty: "target" }, message: "must have required property 'target'" };
              if (vErrors === null) {
                vErrors = [err157];
              } else {
                vErrors.push(err157);
              }
              errors++;
            }
            for (const key9 in data71) {
              if (!(key9 === "id" || key9 === "text" || key9 === "checkedBy" || key9 === "kind" || key9 === "target" || key9 === "rules" || key9 === "approvers" || key9 === "performers")) {
                const err158 = { instancePath: instancePath + "/acceptance/" + i14, schemaPath: "#/properties/acceptance/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key9 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err158];
                } else {
                  vErrors.push(err158);
                }
                errors++;
              }
            }
            if (data71.id !== void 0) {
              let data72 = data71.id;
              if (typeof data72 === "string") {
                if (!pattern4.test(data72)) {
                  const err159 = { instancePath: instancePath + "/acceptance/" + i14 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err159];
                  } else {
                    vErrors.push(err159);
                  }
                  errors++;
                }
              } else {
                const err160 = { instancePath: instancePath + "/acceptance/" + i14 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err160];
                } else {
                  vErrors.push(err160);
                }
                errors++;
              }
            }
            if (data71.text !== void 0) {
              let data73 = data71.text;
              if (typeof data73 === "string") {
                if (func2(data73) < 1) {
                  const err161 = { instancePath: instancePath + "/acceptance/" + i14 + "/text", schemaPath: "#/properties/acceptance/items/properties/text/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err161];
                  } else {
                    vErrors.push(err161);
                  }
                  errors++;
                }
              } else {
                const err162 = { instancePath: instancePath + "/acceptance/" + i14 + "/text", schemaPath: "#/properties/acceptance/items/properties/text/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err162];
                } else {
                  vErrors.push(err162);
                }
                errors++;
              }
            }
            if (data71.checkedBy !== void 0) {
              let data74 = data71.checkedBy;
              if (!(data74 === "\u4EBA" || data74 === "AI")) {
                const err163 = { instancePath: instancePath + "/acceptance/" + i14 + "/checkedBy", schemaPath: "#/properties/acceptance/items/properties/checkedBy/enum", keyword: "enum", params: { allowedValues: schema31.properties.acceptance.items.properties.checkedBy.enum }, message: "must be equal to one of the allowed values" };
                if (vErrors === null) {
                  vErrors = [err163];
                } else {
                  vErrors.push(err163);
                }
                errors++;
              }
            }
            if (data71.kind !== void 0) {
              let data75 = data71.kind;
              if (!(data75 === "verification" || data75 === "completion" || data75 === "confirmation" || data75 === "approval")) {
                const err164 = { instancePath: instancePath + "/acceptance/" + i14 + "/kind", schemaPath: "#/properties/acceptance/items/properties/kind/enum", keyword: "enum", params: { allowedValues: schema31.properties.acceptance.items.properties.kind.enum }, message: "must be equal to one of the allowed values" };
                if (vErrors === null) {
                  vErrors = [err164];
                } else {
                  vErrors.push(err164);
                }
                errors++;
              }
            }
            if (data71.target !== void 0) {
              let data76 = data71.target;
              if (typeof data76 === "string") {
                if (!pattern4.test(data76)) {
                  const err165 = { instancePath: instancePath + "/acceptance/" + i14 + "/target", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err165];
                  } else {
                    vErrors.push(err165);
                  }
                  errors++;
                }
              } else {
                const err166 = { instancePath: instancePath + "/acceptance/" + i14 + "/target", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err166];
                } else {
                  vErrors.push(err166);
                }
                errors++;
              }
            }
            if (data71.rules !== void 0) {
              let data77 = data71.rules;
              if (Array.isArray(data77)) {
                const len15 = data77.length;
                for (let i15 = 0; i15 < len15; i15++) {
                  let data78 = data77[i15];
                  if (typeof data78 === "string") {
                    if (!pattern4.test(data78)) {
                      const err167 = { instancePath: instancePath + "/acceptance/" + i14 + "/rules/" + i15, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err167];
                      } else {
                        vErrors.push(err167);
                      }
                      errors++;
                    }
                  } else {
                    const err168 = { instancePath: instancePath + "/acceptance/" + i14 + "/rules/" + i15, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err168];
                    } else {
                      vErrors.push(err168);
                    }
                    errors++;
                  }
                }
              } else {
                const err169 = { instancePath: instancePath + "/acceptance/" + i14 + "/rules", schemaPath: "#/properties/acceptance/items/properties/rules/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err169];
                } else {
                  vErrors.push(err169);
                }
                errors++;
              }
            }
            if (data71.approvers !== void 0) {
              let data79 = data71.approvers;
              if (data79 && typeof data79 == "object" && !Array.isArray(data79)) {
                if (data79.roles === void 0) {
                  const err170 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers", schemaPath: "#/properties/acceptance/items/properties/approvers/required", keyword: "required", params: { missingProperty: "roles" }, message: "must have required property 'roles'" };
                  if (vErrors === null) {
                    vErrors = [err170];
                  } else {
                    vErrors.push(err170);
                  }
                  errors++;
                }
                for (const key10 in data79) {
                  if (!(key10 === "roles" || key10 === "count")) {
                    const err171 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers", schemaPath: "#/properties/acceptance/items/properties/approvers/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key10 }, message: "must NOT have additional properties" };
                    if (vErrors === null) {
                      vErrors = [err171];
                    } else {
                      vErrors.push(err171);
                    }
                    errors++;
                  }
                }
                if (data79.roles !== void 0) {
                  let data80 = data79.roles;
                  if (Array.isArray(data80)) {
                    if (data80.length < 1) {
                      const err172 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers/roles", schemaPath: "#/properties/acceptance/items/properties/approvers/properties/roles/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                      if (vErrors === null) {
                        vErrors = [err172];
                      } else {
                        vErrors.push(err172);
                      }
                      errors++;
                    }
                    const len16 = data80.length;
                    for (let i16 = 0; i16 < len16; i16++) {
                      let data81 = data80[i16];
                      if (typeof data81 === "string") {
                        if (!pattern4.test(data81)) {
                          const err173 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers/roles/" + i16, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                          if (vErrors === null) {
                            vErrors = [err173];
                          } else {
                            vErrors.push(err173);
                          }
                          errors++;
                        }
                      } else {
                        const err174 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers/roles/" + i16, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                        if (vErrors === null) {
                          vErrors = [err174];
                        } else {
                          vErrors.push(err174);
                        }
                        errors++;
                      }
                    }
                  } else {
                    const err175 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers/roles", schemaPath: "#/properties/acceptance/items/properties/approvers/properties/roles/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                    if (vErrors === null) {
                      vErrors = [err175];
                    } else {
                      vErrors.push(err175);
                    }
                    errors++;
                  }
                }
                if (data79.count !== void 0) {
                  let data82 = data79.count;
                  if (!(typeof data82 == "number" && (!(data82 % 1) && !isNaN(data82)))) {
                    const err176 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers/count", schemaPath: "#/properties/acceptance/items/properties/approvers/properties/count/type", keyword: "type", params: { type: "integer" }, message: "must be integer" };
                    if (vErrors === null) {
                      vErrors = [err176];
                    } else {
                      vErrors.push(err176);
                    }
                    errors++;
                  }
                  if (typeof data82 == "number") {
                    if (data82 < 1 || isNaN(data82)) {
                      const err177 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers/count", schemaPath: "#/properties/acceptance/items/properties/approvers/properties/count/minimum", keyword: "minimum", params: { comparison: ">=", limit: 1 }, message: "must be >= 1" };
                      if (vErrors === null) {
                        vErrors = [err177];
                      } else {
                        vErrors.push(err177);
                      }
                      errors++;
                    }
                  }
                }
              } else {
                const err178 = { instancePath: instancePath + "/acceptance/" + i14 + "/approvers", schemaPath: "#/properties/acceptance/items/properties/approvers/type", keyword: "type", params: { type: "object" }, message: "must be object" };
                if (vErrors === null) {
                  vErrors = [err178];
                } else {
                  vErrors.push(err178);
                }
                errors++;
              }
            }
            if (data71.performers !== void 0) {
              let data83 = data71.performers;
              if (data83 && typeof data83 == "object" && !Array.isArray(data83)) {
                if (data83.roles === void 0) {
                  const err179 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers", schemaPath: "#/properties/acceptance/items/properties/performers/required", keyword: "required", params: { missingProperty: "roles" }, message: "must have required property 'roles'" };
                  if (vErrors === null) {
                    vErrors = [err179];
                  } else {
                    vErrors.push(err179);
                  }
                  errors++;
                }
                for (const key11 in data83) {
                  if (!(key11 === "roles")) {
                    const err180 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers", schemaPath: "#/properties/acceptance/items/properties/performers/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key11 }, message: "must NOT have additional properties" };
                    if (vErrors === null) {
                      vErrors = [err180];
                    } else {
                      vErrors.push(err180);
                    }
                    errors++;
                  }
                }
                if (data83.roles !== void 0) {
                  let data84 = data83.roles;
                  if (Array.isArray(data84)) {
                    if (data84.length < 1) {
                      const err181 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers/roles", schemaPath: "#/properties/acceptance/items/properties/performers/properties/roles/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                      if (vErrors === null) {
                        vErrors = [err181];
                      } else {
                        vErrors.push(err181);
                      }
                      errors++;
                    }
                    const len17 = data84.length;
                    for (let i17 = 0; i17 < len17; i17++) {
                      let data85 = data84[i17];
                      if (typeof data85 === "string") {
                        if (!pattern4.test(data85)) {
                          const err182 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers/roles/" + i17, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                          if (vErrors === null) {
                            vErrors = [err182];
                          } else {
                            vErrors.push(err182);
                          }
                          errors++;
                        }
                      } else {
                        const err183 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers/roles/" + i17, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                        if (vErrors === null) {
                          vErrors = [err183];
                        } else {
                          vErrors.push(err183);
                        }
                        errors++;
                      }
                    }
                  } else {
                    const err184 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers/roles", schemaPath: "#/properties/acceptance/items/properties/performers/properties/roles/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                    if (vErrors === null) {
                      vErrors = [err184];
                    } else {
                      vErrors.push(err184);
                    }
                    errors++;
                  }
                }
              } else {
                const err185 = { instancePath: instancePath + "/acceptance/" + i14 + "/performers", schemaPath: "#/properties/acceptance/items/properties/performers/type", keyword: "type", params: { type: "object" }, message: "must be object" };
                if (vErrors === null) {
                  vErrors = [err185];
                } else {
                  vErrors.push(err185);
                }
                errors++;
              }
            }
          } else {
            const err186 = { instancePath: instancePath + "/acceptance/" + i14, schemaPath: "#/properties/acceptance/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err186];
            } else {
              vErrors.push(err186);
            }
            errors++;
          }
        }
      } else {
        const err187 = { instancePath: instancePath + "/acceptance", schemaPath: "#/properties/acceptance/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err187];
        } else {
          vErrors.push(err187);
        }
        errors++;
      }
    }
    if (data.separations !== void 0) {
      let data86 = data.separations;
      if (Array.isArray(data86)) {
        const len18 = data86.length;
        for (let i18 = 0; i18 < len18; i18++) {
          let data87 = data86[i18];
          if (data87 && typeof data87 == "object" && !Array.isArray(data87)) {
            if (data87.id === void 0) {
              const err188 = { instancePath: instancePath + "/separations/" + i18, schemaPath: "#/properties/separations/items/required", keyword: "required", params: { missingProperty: "id" }, message: "must have required property 'id'" };
              if (vErrors === null) {
                vErrors = [err188];
              } else {
                vErrors.push(err188);
              }
              errors++;
            }
            if (data87.type === void 0) {
              const err189 = { instancePath: instancePath + "/separations/" + i18, schemaPath: "#/properties/separations/items/required", keyword: "required", params: { missingProperty: "type" }, message: "must have required property 'type'" };
              if (vErrors === null) {
                vErrors = [err189];
              } else {
                vErrors.push(err189);
              }
              errors++;
            }
            if (data87.conditions === void 0) {
              const err190 = { instancePath: instancePath + "/separations/" + i18, schemaPath: "#/properties/separations/items/required", keyword: "required", params: { missingProperty: "conditions" }, message: "must have required property 'conditions'" };
              if (vErrors === null) {
                vErrors = [err190];
              } else {
                vErrors.push(err190);
              }
              errors++;
            }
            if (data87.applies === void 0) {
              const err191 = { instancePath: instancePath + "/separations/" + i18, schemaPath: "#/properties/separations/items/required", keyword: "required", params: { missingProperty: "applies" }, message: "must have required property 'applies'" };
              if (vErrors === null) {
                vErrors = [err191];
              } else {
                vErrors.push(err191);
              }
              errors++;
            }
            for (const key12 in data87) {
              if (!(key12 === "id" || key12 === "type" || key12 === "conditions" || key12 === "applies" || key12 === "text")) {
                const err192 = { instancePath: instancePath + "/separations/" + i18, schemaPath: "#/properties/separations/items/additionalProperties", keyword: "additionalProperties", params: { additionalProperty: key12 }, message: "must NOT have additional properties" };
                if (vErrors === null) {
                  vErrors = [err192];
                } else {
                  vErrors.push(err192);
                }
                errors++;
              }
            }
            if (data87.id !== void 0) {
              let data88 = data87.id;
              if (typeof data88 === "string") {
                if (!pattern4.test(data88)) {
                  const err193 = { instancePath: instancePath + "/separations/" + i18 + "/id", schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                  if (vErrors === null) {
                    vErrors = [err193];
                  } else {
                    vErrors.push(err193);
                  }
                  errors++;
                }
              } else {
                const err194 = { instancePath: instancePath + "/separations/" + i18 + "/id", schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err194];
                } else {
                  vErrors.push(err194);
                }
                errors++;
              }
            }
            if (data87.type !== void 0) {
              let data89 = data87.type;
              if (!(data89 === "distinct-persons" || data89 === "not-performer")) {
                const err195 = { instancePath: instancePath + "/separations/" + i18 + "/type", schemaPath: "#/properties/separations/items/properties/type/enum", keyword: "enum", params: { allowedValues: schema31.properties.separations.items.properties.type.enum }, message: "must be equal to one of the allowed values" };
                if (vErrors === null) {
                  vErrors = [err195];
                } else {
                  vErrors.push(err195);
                }
                errors++;
              }
            }
            if (data87.conditions !== void 0) {
              let data90 = data87.conditions;
              if (Array.isArray(data90)) {
                if (data90.length < 1) {
                  const err196 = { instancePath: instancePath + "/separations/" + i18 + "/conditions", schemaPath: "#/properties/separations/items/properties/conditions/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
                  if (vErrors === null) {
                    vErrors = [err196];
                  } else {
                    vErrors.push(err196);
                  }
                  errors++;
                }
                const len19 = data90.length;
                for (let i19 = 0; i19 < len19; i19++) {
                  let data91 = data90[i19];
                  if (typeof data91 === "string") {
                    if (!pattern4.test(data91)) {
                      const err197 = { instancePath: instancePath + "/separations/" + i18 + "/conditions/" + i19, schemaPath: "#/$defs/id/pattern", keyword: "pattern", params: { pattern: "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$" }, message: 'must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$"' };
                      if (vErrors === null) {
                        vErrors = [err197];
                      } else {
                        vErrors.push(err197);
                      }
                      errors++;
                    }
                  } else {
                    const err198 = { instancePath: instancePath + "/separations/" + i18 + "/conditions/" + i19, schemaPath: "#/$defs/id/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                    if (vErrors === null) {
                      vErrors = [err198];
                    } else {
                      vErrors.push(err198);
                    }
                    errors++;
                  }
                }
              } else {
                const err199 = { instancePath: instancePath + "/separations/" + i18 + "/conditions", schemaPath: "#/properties/separations/items/properties/conditions/type", keyword: "type", params: { type: "array" }, message: "must be array" };
                if (vErrors === null) {
                  vErrors = [err199];
                } else {
                  vErrors.push(err199);
                }
                errors++;
              }
            }
            if (data87.applies !== void 0) {
              let data92 = data87.applies;
              if (!(data92 === "always" || data92 === "when-policy")) {
                const err200 = { instancePath: instancePath + "/separations/" + i18 + "/applies", schemaPath: "#/properties/separations/items/properties/applies/enum", keyword: "enum", params: { allowedValues: schema31.properties.separations.items.properties.applies.enum }, message: "must be equal to one of the allowed values" };
                if (vErrors === null) {
                  vErrors = [err200];
                } else {
                  vErrors.push(err200);
                }
                errors++;
              }
            }
            if (data87.text !== void 0) {
              let data93 = data87.text;
              if (typeof data93 === "string") {
                if (func2(data93) < 1) {
                  const err201 = { instancePath: instancePath + "/separations/" + i18 + "/text", schemaPath: "#/properties/separations/items/properties/text/minLength", keyword: "minLength", params: { limit: 1 }, message: "must NOT have fewer than 1 characters" };
                  if (vErrors === null) {
                    vErrors = [err201];
                  } else {
                    vErrors.push(err201);
                  }
                  errors++;
                }
              } else {
                const err202 = { instancePath: instancePath + "/separations/" + i18 + "/text", schemaPath: "#/properties/separations/items/properties/text/type", keyword: "type", params: { type: "string" }, message: "must be string" };
                if (vErrors === null) {
                  vErrors = [err202];
                } else {
                  vErrors.push(err202);
                }
                errors++;
              }
            }
          } else {
            const err203 = { instancePath: instancePath + "/separations/" + i18, schemaPath: "#/properties/separations/items/type", keyword: "type", params: { type: "object" }, message: "must be object" };
            if (vErrors === null) {
              vErrors = [err203];
            } else {
              vErrors.push(err203);
            }
            errors++;
          }
        }
      } else {
        const err204 = { instancePath: instancePath + "/separations", schemaPath: "#/properties/separations/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err204];
        } else {
          vErrors.push(err204);
        }
        errors++;
      }
    }
    if (data.gates !== void 0) {
      let data94 = data.gates;
      if (Array.isArray(data94)) {
        const len20 = data94.length;
        for (let i20 = 0; i20 < len20; i20++) {
          if (!validate44(data94[i20], { instancePath: instancePath + "/gates/" + i20, parentData: data94, parentDataProperty: i20, rootData, dynamicAnchors })) {
            vErrors = vErrors === null ? validate44.errors : vErrors.concat(validate44.errors);
            errors = vErrors.length;
          }
        }
      } else {
        const err205 = { instancePath: instancePath + "/gates", schemaPath: "#/properties/gates/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err205];
        } else {
          vErrors.push(err205);
        }
        errors++;
      }
    }
    if (data.placements !== void 0) {
      let data96 = data.placements;
      if (Array.isArray(data96)) {
        if (data96.length < 1) {
          const err206 = { instancePath: instancePath + "/placements", schemaPath: "#/properties/placements/minItems", keyword: "minItems", params: { limit: 1 }, message: "must NOT have fewer than 1 items" };
          if (vErrors === null) {
            vErrors = [err206];
          } else {
            vErrors.push(err206);
          }
          errors++;
        }
        const len21 = data96.length;
        for (let i21 = 0; i21 < len21; i21++) {
          if (!validate46(data96[i21], { instancePath: instancePath + "/placements/" + i21, parentData: data96, parentDataProperty: i21, rootData, dynamicAnchors })) {
            vErrors = vErrors === null ? validate46.errors : vErrors.concat(validate46.errors);
            errors = vErrors.length;
          }
        }
      } else {
        const err207 = { instancePath: instancePath + "/placements", schemaPath: "#/properties/placements/type", keyword: "type", params: { type: "array" }, message: "must be array" };
        if (vErrors === null) {
          vErrors = [err207];
        } else {
          vErrors.push(err207);
        }
        errors++;
      }
    }
  } else {
    const err208 = { instancePath, schemaPath: "#/type", keyword: "type", params: { type: "object" }, message: "must be object" };
    if (vErrors === null) {
      vErrors = [err208];
    } else {
      vErrors.push(err208);
    }
    errors++;
  }
  validate20.errors = vErrors;
  return errors === 0;
}
validate20.evaluated = { "props": true, "dynamicProps": false, "dynamicItems": false };
export {
  validate
};
