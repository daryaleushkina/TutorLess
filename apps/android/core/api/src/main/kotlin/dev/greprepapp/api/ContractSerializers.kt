package dev.greprepapp.api

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonUnquotedLiteral
import kotlinx.serialization.modules.SerializersModule
import java.math.BigDecimal
import java.net.URI
import java.net.URISyntaxException

/**
 * Генератор помечает числа `number` и адреса `format: uri` как @Contextual (EssayBand, EssayTopics.poolUrl): разбор
 * JSON берёт их сериализаторы отсюда. Без них такой ответ не разобрался бы вовсе.
 */
internal val contractSerializers: SerializersModule =
    SerializersModule {
        contextual(BigDecimal::class, BigDecimalSerializer)
        contextual(URI::class, UriSerializer)
    }

/** Число договора как есть, без округления через Double: 3.5 остаётся 3.5. Строка вместо числа — ошибка договора. */
internal object BigDecimalSerializer : KSerializer<BigDecimal> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.math.BigDecimal", PrimitiveKind.DOUBLE)

    override fun deserialize(decoder: Decoder): BigDecimal {
        val json = decoder as? JsonDecoder ?: throw SerializationException("BigDecimal: JSON only")
        val element = json.decodeJsonElement() as? JsonPrimitive ?: throw SerializationException("BigDecimal: not a number")
        if (element.isString) throw SerializationException("BigDecimal: a string instead of a number")
        return element.content.toBigDecimalOrNull() ?: throw SerializationException("BigDecimal: not a number")
    }

    @OptIn(ExperimentalSerializationApi::class)
    override fun serialize(
        encoder: Encoder,
        value: BigDecimal,
    ) {
        val json = encoder as? JsonEncoder ?: throw SerializationException("BigDecimal: JSON only")
        json.encodeJsonElement(JsonUnquotedLiteral(value.toPlainString()))
    }
}

/** Адрес строкой; неверный адрес — ошибка договора, а не падение приложения. */
internal object UriSerializer : KSerializer<URI> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.net.URI", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): URI =
        try {
            URI(decoder.decodeString())
        } catch (bad: URISyntaxException) {
            throw SerializationException("URI: ${bad.reason}")
        }

    override fun serialize(
        encoder: Encoder,
        value: URI,
    ) = encoder.encodeString(value.toString())
}
