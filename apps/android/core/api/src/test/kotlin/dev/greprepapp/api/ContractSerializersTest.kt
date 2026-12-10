package dev.greprepapp.api

import dev.greprepapp.api.models.EssayBand
import dev.greprepapp.api.models.EssayQuota
import dev.greprepapp.api.models.EssayTopics
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.math.BigDecimal
import java.net.URI

/** Числа и адреса, которые генератор помечает @Contextual: полоса оценки эссе и пул тем ETS. */
class ContractSerializersTest {
    @Test
    fun bandNumbersReadExactlyAndWriteBackAsNumbers() {
        val band = ApiJson.decodeFromString(EssayBand.serializer(), """{"low":3.5,"high":4.5,"nearest":4}""")
        assertEquals(EssayBand(BigDecimal("3.5"), BigDecimal("4.5"), BigDecimal("4")), band)
        assertEquals("""{"low":3.5,"high":4.5,"nearest":4}""", ApiJson.encodeToString(EssayBand.serializer(), band))
    }

    @Test
    fun aStringInsteadOfANumberIsAContractError() {
        assertThrows(SerializationException::class.java) {
            ApiJson.decodeFromString(EssayBand.serializer(), """{"low":"3.5","high":4.5,"nearest":4}""")
        }
        assertThrows(SerializationException::class.java) {
            ApiJson.decodeFromString(EssayBand.serializer(), """{"low":{},"high":4.5,"nearest":4}""")
        }
    }

    @Test
    fun poolUrlReadsAndABrokenAddressIsAContractError() {
        val quota = """{"limit":20,"used":2,"remaining":18,"resetsAt":"2027-01-14T00:00:00Z"}"""
        val topics =
            ApiJson.decodeFromString(
                EssayTopics.serializer(),
                """{"topics":[],"poolUrl":"https://www.ets.org/pool","quota":$quota}""",
            )
        assertEquals(URI("https://www.ets.org/pool"), topics.poolUrl)
        assertEquals(EssayQuota(20, 2, 18, "2027-01-14T00:00:00Z"), topics.quota)
        assertEquals(
            """{"topics":[],"poolUrl":"https://www.ets.org/pool","quota":$quota}""",
            ApiJson.encodeToString(EssayTopics.serializer(), topics),
        )
        assertThrows(SerializationException::class.java) {
            ApiJson.decodeFromString(EssayTopics.serializer(), """{"topics":[],"poolUrl":"not a url","quota":$quota}""")
        }
    }
}
