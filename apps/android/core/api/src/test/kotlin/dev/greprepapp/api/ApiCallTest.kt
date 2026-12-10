package dev.greprepapp.api

import dev.greprepapp.api.models.ClientError
import dev.greprepapp.api.models.ClientKind
import dev.greprepapp.api.models.DevSignIn
import dev.greprepapp.api.models.Role
import dev.greprepapp.api.models.SessionTransport
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.SocketEffect
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Duration

class ApiCallTest {
    private val server = MockWebServer()
    private lateinit var api: GrePrepApi

    @Test
    fun activeExamReadsNullAndKnownValues() =
        runTest {
            for (exam in listOf("null", "\"gre\"", "\"toefl\"")) {
                server.enqueue(
                    json(200, """{"id":"fixture","name":"Fixture","role":"user","locale":"ru","activeExam":$exam,"identities":[]}"""),
                )
                val result = apiCall { api.account.getMe() } as ApiResult.Ok
                assertEquals(if (exam == "null") null else exam.trim('"'), result.value.activeExam?.value)
            }
        }

    @Before
    fun setUp() {
        server.start()
        api = GrePrepApi(server.url("/"), OkHttpClient.Builder().callTimeout(Duration.ofSeconds(5)).build())
    }

    @After
    fun tearDown() {
        server.close()
    }

    private fun json(
        code: Int,
        body: String,
        requestId: String? = null,
    ): MockResponse {
        val builder =
            MockResponse
                .Builder()
                .code(code)
                .addHeader("Content-Type", "application/json")
                .body(body)
        if (requestId != null) builder.addHeader("X-Request-Id", requestId)
        return builder.build()
    }

    @Test
    fun okResponseIsDecodedAndUnknownFieldsAreSkipped() =
        runTest {
            // Сервер обновляется раньше приложения: новое поле не должно ломать установленные версии.
            server.enqueue(
                json(
                    200,
                    """{"id":"fixture","name":"Fixture","role":"user","locale":"ru","activeExam":null,"identities":[],"newField":{"a":1}}""",
                ),
            )
            val result = apiCall { api.account.getMe() }
            result as ApiResult.Ok
            assertEquals(Role.USER, result.value.role)
        }

    @Test
    fun missingRequiredFieldIsUnexpectedNotEmptySuccess() =
        runTest {
            server.enqueue(json(200, """{"id":"fixture"}"""))
            val result = apiCall { api.account.getMe() }
            assertTrue(result is ApiResult.Failed && result.failure is ApiFailure.Unexpected)
        }

    @Test
    fun saveEssayTakesNoContentAndVersionAlike() =
        runTest {
            val body =
                dev.greprepapp.api.models
                    .EssayBody("Text.", "2026-12-10T10:00:00Z")
            server.enqueue(MockResponse.Builder().code(204).build())
            assertEquals(ApiResult.Ok(Unit), apiCallIgnoringBody { api.essays.saveEssay("e1", body) })
            server.enqueue(json(200, """{"revision":2,"savedAt":"2026-12-10T10:00:00Z"}"""))
            assertEquals(ApiResult.Ok(Unit), apiCallIgnoringBody { api.essays.saveEssay("e1", body) })
        }

    @Test
    fun unauthorizedMeansSessionIsGone() =
        runTest {
            server.enqueue(json(401, """{"code":"unauthorized","message":"no session","requestId":"r1"}"""))
            assertEquals(ApiResult.Failed(ApiFailure.Unauthorized), apiCall { api.account.getMe() })
        }

    @Test
    fun proxyWithoutServerIsOffline() =
        runTest {
            for (status in listOf(502, 503, 504)) {
                server.enqueue(
                    MockResponse
                        .Builder()
                        .code(status)
                        .body("<html>Bad Gateway</html>")
                        .build(),
                )
                assertEquals(ApiResult.Failed(ApiFailure.Offline), apiCall { api.account.getMe() })
            }
        }

    // Оценку эссе выключил или не довёл сам сервер: у экрана свой текст, а не «нет сети». Прочие 502–504 с телом
    // договора (база недоступна — internal) остаются «нет сети», как раньше.
    @Test
    fun essayScoringCodesOnProxyStatusesComeFromTheServer() =
        runTest {
            server.enqueue(json(503, """{"code":"essay_scoring_unavailable","message":"off","requestId":"r-1"}"""))
            assertEquals(
                ApiResult.Failed(ApiFailure.Server(503, "essay_scoring_unavailable", "r-1")),
                apiCall { api.essays.listEssayTopics() },
            )
            server.enqueue(json(502, """{"code":"essay_scoring_failed","message":"model","requestId":"r-2"}"""))
            assertEquals(
                ApiResult.Failed(ApiFailure.Server(502, "essay_scoring_failed", "r-2")),
                apiCall { api.essays.listEssays() },
            )
            server.enqueue(json(503, """{"code":"internal","message":"database unavailable","requestId":"r-3"}"""))
            assertEquals(ApiResult.Failed(ApiFailure.Offline), apiCall { api.essays.listEssays() })
        }

    @Test
    fun contractErrorCarriesCodeAndRequestId() =
        runTest {
            server.enqueue(json(429, """{"code":"too_many_requests","message":"slow down","requestId":"req-9"}"""))
            assertEquals(
                ApiResult.Failed(ApiFailure.Server(429, "too_many_requests", "req-9")),
                apiCall { api.account.getMe() },
            )
        }

    @Test
    fun errorWithoutContractBodyFallsBackToStatusAndHeader() =
        runTest {
            server.enqueue(
                MockResponse
                    .Builder()
                    .code(500)
                    .addHeader("X-Request-Id", "hdr-1")
                    .body("oops")
                    .build(),
            )
            val failure = (apiCall { api.account.getMe() } as ApiResult.Failed).failure
            assertEquals(ApiFailure.Server(500, "http_500", "hdr-1"), failure)
            assertTrue(failure.isReportable)
        }

    @Test
    fun clientErrorsAreNotReportedButServerFailuresAre() {
        assertFalse(ApiFailure.Offline.isReportable)
        assertFalse(ApiFailure.Unauthorized.isReportable)
        assertFalse(ApiFailure.Server(400, "bad_request", null).isReportable)
        assertTrue(ApiFailure.Server(503, "internal", null).isReportable)
        assertTrue(ApiFailure.Unexpected("x").isReportable)
    }

    @Test
    fun brokenConnectionIsOffline() =
        runTest {
            server.enqueue(MockResponse.Builder().onRequestStart(SocketEffect.CloseSocket()).build())
            assertEquals(ApiResult.Failed(ApiFailure.Offline), apiCall { api.account.getMe() })
        }

    @Test
    fun truncatedSuccessBodyIsOfflineNotEmptySuccess() =
        runTest {
            // 200 с оборванным телом — сбой сети, а не пустой успех (docs/HANDOFF.md, «Клиент»).
            server.enqueue(
                MockResponse
                    .Builder()
                    .code(200)
                    .addHeader("Content-Type", "application/json")
                    .addHeader("Content-Length", "500")
                    .body("""{"id":""")
                    .onResponseBody(SocketEffect.ShutdownConnection)
                    .build(),
            )
            assertEquals(ApiResult.Failed(ApiFailure.Offline), apiCall { api.account.getMe() })
        }

    @Test
    fun unreachableServerIsOffline() =
        runTest {
            val url = server.url("/")
            server.close()
            val closed = GrePrepApi(url, OkHttpClient())
            assertEquals(ApiResult.Failed(ApiFailure.Offline), apiCall { closed.account.getMe() })
        }

    @Test
    fun requestsOmitAbsentOptionalFields() =
        runTest {
            // Сервер (ogen) отклоняет null вместо отсутствующего поля и лишние поля.
            server.enqueue(MockResponse.Builder().code(204).build())
            apiCallNoContent {
                api.public.reportClientError(
                    ClientError(message = "m", clientKind = ClientKind.ANDROID, appVersion = "1", occurredAt = "t"),
                )
            }
            val body = server.takeRequest().body!!.utf8()
            assertEquals("""{"message":"m","clientKind":"android","appVersion":"1","occurredAt":"t"}""", body)
        }

    @Test
    fun enumsAreSentAsContractValues() =
        runTest {
            server.enqueue(json(500, "{}"))
            apiCall { api.auth.signInForDevelopment(DevSignIn(name = "a", transport = SessionTransport.BEARER)) }
            assertEquals("""{"name":"a","transport":"bearer"}""", server.takeRequest().body!!.utf8())
        }
}
