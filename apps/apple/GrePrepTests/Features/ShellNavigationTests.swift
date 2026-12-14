import Testing

@testable import GrePrep

@Suite("Оболочка: профиль при смене ширины")
struct ShellNavigationTests {
    @Test("темы эссе — в стеке «Экзамена»; начатое эссе убирает их, профиль остаётся")
    func essayTopicsRoute() {
        var navigation = ShellNavigation(initialTab: .exam)
        navigation.openEssayTopics()
        #expect(navigation.paths[.exam] == [.essayTopics])
        #expect(!navigation.profileIsVisible)
        navigation.openProfile(in: .exam)
        #expect(navigation.profileIsVisible)
        navigation.closeEssayTopics()
        #expect(navigation.paths[.exam] == [.profile])
        navigation.closeEssayTopics()
        #expect(navigation.paths[.exam] == [.profile])
    }

    @Test("эссе поверх вкладок закрывается только своим закрытием: позднее закрытие прежнего эссе не трогает новое")
    @MainActor
    func essayClosesOnlyItself() {
        let essays = essayModel(StubServer())
        let first = EssaySession(id: "6f1c9a52-7d3e-4b8a-9c21-5e0d4a7b8c90", essays: essays)
        let second = EssaySession(id: "0b6c2a43-9d1e-4f7a-8b35-2c4e6d8f0a17", essays: essays)
        var navigation = ShellNavigation(initialTab: .exam)
        navigation.openEssay(first)
        #expect(navigation.essay?.id == first.id)
        var closed = navigation.closeEssay(first.id)
        #expect(closed)
        #expect(navigation.essay == nil)
        navigation.openEssay(second)
        // Ответ удаления первого эссе пришёл, когда открыто уже второе.
        closed = navigation.closeEssay(first.id)
        #expect(!closed)
        #expect(navigation.essay?.id == second.id)
        closed = navigation.closeEssay(second.id)
        #expect(closed)
        #expect(navigation.essay == nil)
        closed = navigation.closeEssay(second.id)
        #expect(!closed)
    }

    @Test("повтор значения TabView при активации окна не снимает профиль")
    func tabViewEchoKeepsProfile() {
        var navigation = ShellNavigation(initialTab: .progress)
        navigation.openProfile(in: .progress)
        navigation.selectTab(.progress)
        #expect(navigation.profileIsVisible)
        #expect(navigation.paths[.progress] == [.profile])
        navigation.selectTab(.training)
        #expect(navigation.selection == .training)
        #expect(!navigation.profileIsVisible)
    }

    @Test("узкий профиль становится пунктом sidebar и возвращается в стек", arguments: AppTab.allCases)
    func profileMovesWithWidth(tab: AppTab) {
        var navigation = ShellNavigation(initialTab: tab)
        navigation.openProfile(in: tab)
        #expect(navigation.paths[tab] == [.profile])
        navigation.setWide(true)
        #expect(navigation.profileIsVisible)
        #expect(navigation.sidebarSelection == .profile)
        #expect(navigation.paths[tab, default: []].isEmpty)
        navigation.setWide(false)
        #expect(navigation.profileIsVisible)
        #expect(navigation.sidebarSelection == .tab(tab))
        #expect(navigation.paths[tab] == [.profile])
        navigation.setWide(false)
        #expect(navigation.paths[tab] == [.profile])
    }

    @Test("текущий раздел открывается после переноса профиля в обе стороны", arguments: [false, true])
    func currentTabClosesProfile(startWide: Bool) {
        var navigation = ShellNavigation()
        navigation.setWide(startWide)
        navigation.openProfile(in: .training)
        navigation.setWide(!startWide)
        navigation.selectSidebar(.tab(.training))
        #expect(navigation.selection == .training)
        #expect(!navigation.profileIsVisible)
        #expect(navigation.paths[.training, default: []].isEmpty)
        navigation.setWide(startWide)
        #expect(!navigation.profileIsVisible)
    }

    @Test("начальный профиль существует только в одном месте", arguments: [false, true])
    func initialProfile(wide: Bool) {
        var navigation = ShellNavigation(initialTab: .progress, profile: true)
        navigation.setWide(wide)
        #expect(navigation.profileIsVisible)
        #expect(navigation.sidebarSelection == (wide ? .profile : .tab(.progress)))
        #expect(navigation.paths[.progress, default: []] == (wide ? [] : [.profile]))
        navigation.selectSidebar(.tab(.progress))
        #expect(!navigation.profileIsVisible)
    }
}
